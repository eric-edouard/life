package com.ericedouard.life.dictation

import java.util.UUID
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

/** One microphone capture run (16 kHz mono Int16 PCM). Implemented in V1b using `AudioRecord`. */
class DictationRun(
    val level: () -> Float,
    val audioSoFar: (() -> ByteArray?)? = null,
    val recoveryId: String? = null,
    val finish: suspend () -> ByteArray,
)

/** Host-side transcription error wrapping the underlying cause so `Dictation.Problem` keeps the server's reason. */
class DictationHostFailure(val underlying: Throwable) : Exception(underlying.message, underlying)

/** On-device recognizer error seam for V1b (`createOnDeviceSpeechRecognizer`). */
sealed class LocalDictationError(message: String) : Exception(message) {
    data object UnsupportedDevice : LocalDictationError("unsupported_device")
    data object UnsupportedLanguage : LocalDictationError("unsupported_language")
    data object ModelUnavailable : LocalDictationError("model_unavailable")
    data object TranscriptionFailed : LocalDictationError("transcription_failed")
}

/** Microphone start failure thrown by `begin`. */
enum class DictationStartFailure { Busy, NotStarted, Refused, UnsupportedDevice, UnsupportedLanguage }

class DictationStartException(val failure: DictationStartFailure) : Exception(failure.name)

/**
 * Pure dictation state machine (port of Swift `Dictation.swift` + `Dictation+Problem.swift` + `Dictation+Streaming.swift`).
 * - Words Life doubts land under `"Some words may be wrong.\nCheck them before you send."` and NEVER auto-send.
 * - Unlanded recovery audio stays on disk until `confirmLanded(id)`, explicit `cancel()`, or expiry.
 * - `suspend()` pauses active capture on navigation without deleting unlanded recovery audio.
 * - Zero slide-to-send (`#5340`); `disarmSend()` prevents Matter-to-Thread auto-send (`#5342`).
 */
class Dictation(
    private val scope: CoroutineScope,
    private val begin: suspend (ended: () -> Unit) -> DictationRun,
    private val transcribe: suspend (ByteArray) -> Written,
    private val isPermissionRefused: () -> Boolean,
    private val listenAhead: (suspend (ByteArray) -> String?)? = null,
    val recoveryStore: DictationRecoveryStore? = null,
    var recoveryTarget: String? = null,
    var keepsRecovery: Boolean = true,
    var liveDestination: (() -> String?)? = null,
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val onCancel: (() -> Unit)? = null,
    private val answerTimeoutMs: Long = ANSWER_TIMEOUT_MS,
    private val aheadEveryMs: Long = AHEAD_EVERY_MS,
    private val sampleEveryMs: Long = SAMPLE_EVERY_MS,
    /** Between a saved recording's own tries: 5 s, then twice as long each time, a minute at most. */
    private val retryWaitMs: (Int) -> Long = { attempt -> minOf(5_000L shl minOf(attempt, 4), 60_000L) },
) {
    enum class Phase { Rest, Starting, Listening, Writing }
    enum class Target { Composer, Field }

    data class Written(val text: String, val isUnsure: Boolean = false, val isFromHost: Boolean = false)

    data class Landed(
        val id: String = UUID.randomUUID().toString(),
        val words: String,
        val isUnsure: Boolean,
        val recoveryId: String?,
        val sendDestination: String?,
        internal val sends: Boolean,
        val recoveryTarget: String? = null,
        /** He tapped Send; unsure words wait for him all the same. */
        val isSendAsked: Boolean = sends,
    ) {
        fun shouldSend(target: Target, currentDestination: String? = null): Boolean {
            if (!sends) return false
            if (target == Target.Composer && words.trim().isEmpty()) return false
            if (sendDestination != null) return currentDestination == sendDestination
            return true
        }
    }

    sealed class Problem {
        data object Busy : Problem()
        /** The recording is kept for another try. */
        sealed class Saved(val audio: ByteArray) : Problem() {
            override fun equals(other: Any?): Boolean =
                this === other || (other is Saved && javaClass == other.javaClass && audio.contentEquals(other.audio))
            override fun hashCode(): Int = 31 * javaClass.hashCode() + audio.contentHashCode()
        }
        class HostFailed(val reason: String, audio: ByteArray) : Saved(audio)
        /** The computer answered that its speech service is starting or busy, or gave no answer in time. */
        class HostNotReady(audio: ByteArray) : Saved(audio)
        /** The computer has no speech service at all. */
        class HostOff(audio: ByteArray) : Saved(audio)
        class LocalUnavailable(audio: ByteArray) : Saved(audio)
        class NotReached(audio: ByteArray) : Saved(audio)
        class NothingHeard(audio: ByteArray) : Saved(audio)
        class NotWrittenRetry(audio: ByteArray) : Saved(audio)
        data object NotStarted : Problem()
        data object NotWritten : Problem()
        data object Refused : Problem()
        data object UnsupportedDevice : Problem()
        data object UnsupportedLanguage : Problem()
        data object Unsure : Problem()

        val line: String
            get() = when (this) {
                is NotReached -> "Can’t reach your computer\nYour recording is saved. Life keeps trying."
                is HostNotReady -> "Your computer isn’t ready\nYour recording is saved. Life keeps trying."
                is LocalUnavailable -> "Speech is downloading\nYour recording is saved. Life keeps trying."
                is HostOff -> "Speech isn’t set up\nYour recording is saved."
                is HostFailed -> "Your computer had a problem\nYour recording is saved."
                is NothingHeard -> "No words heard\nYour recording is saved."
                is NotWrittenRetry -> "Not written yet\nYour recording is saved."
                NotWritten -> "Nothing was recorded"
                Refused -> "Life cannot use the microphone."
                Busy -> "The microphone is busy. Try again after your call."
                NotStarted -> "Dictation could not start. Try again."
                UnsupportedDevice -> "On-device dictation isn’t supported on this phone."
                UnsupportedLanguage -> "On-device dictation doesn’t support this language."
                Unsure -> "Some words may be wrong.\nCheck them before you send."
            }

        val fixLabel: String?
            get() = when (this) {
                is Saved -> "Try again"
                NotWritten -> "Speak again"
                Refused -> "Open Settings"
                Busy, NotStarted, UnsupportedDevice, UnsupportedLanguage, Unsure -> null
            }

        val hasSavedAudio: Boolean
            get() = this is Saved

        /** It passes without him: a computer waking up, a speech model arriving. Life tries again by itself. */
        internal val passesByItself: Boolean
            get() = this is NotReached || this is HostNotReady || this is LocalUnavailable

        companion object {
            fun of(failure: DictationStartFailure): Problem = when (failure) {
                DictationStartFailure.Refused -> Refused
                DictationStartFailure.Busy -> Busy
                DictationStartFailure.NotStarted -> NotStarted
                DictationStartFailure.UnsupportedDevice -> UnsupportedDevice
                DictationStartFailure.UnsupportedLanguage -> UnsupportedLanguage
            }

            fun forFailure(error: Throwable, audio: ByteArray): Problem = when (error) {
                is DictationHostFailure -> {
                    val inner = error.underlying
                    if (inner is ComputerOutOfTime || inner is DictationServerError && inner.code == "identity_busy") {
                        HostNotReady(audio)
                    } else if (inner is DictationServerError && inner.code == "transcription_off") {
                        HostOff(audio)
                    } else if (inner is DictationServerError && inner.message.isNotBlank()) {
                        HostFailed(inner.message, audio)
                    } else if (DictationFailure.of(inner) == DictationFailure.NotReached) {
                        NotReached(audio)
                    } else if (audio.isEmpty()) NotWritten else NotWrittenRetry(audio)
                }
                is LocalDictationError.UnsupportedDevice -> UnsupportedDevice
                is LocalDictationError.UnsupportedLanguage -> UnsupportedLanguage
                is LocalDictationError.ModelUnavailable -> LocalUnavailable(audio)
                is LocalDictationError.TranscriptionFailed -> if (audio.isEmpty()) NotWritten else NotWrittenRetry(audio)
                else -> if (audio.isEmpty()) NotWritten else NotWrittenRetry(audio)
            }
        }
    }

    data class Snapshot(
        val phase: Phase = Phase.Rest,
        val problem: Problem? = null,
        val landed: Landed? = null,
        val levels: List<Double> = emptyList(),
        val isSending: Boolean = false,
        val isRefused: Boolean = false,
        val activeRecoveryId: String? = null,
        /** What his computer hears while he speaks, only to show it: the draft and Send never read it. */
        val heardSoFar: String? = null,
    )

    private val _state = MutableStateFlow(Snapshot(isRefused = isPermissionRefused()))
    val state: StateFlow<Snapshot> = _state.asStateFlow()

    var target: Target = Target.Field
        private set

    /** The target one had before a calendar's choice changed its card: what was recorded there is this field's too. */
    var earlierRecoveryTarget: (String) -> String? = { null }

    private var run = 0
    private val abortedRuns = mutableSetOf<Int>()
    var runStartedMs = 0L
        private set
    private var recordingTarget: String? = null
    private var sendDestination: String? = null
    private var lastConsumedLandedId: String? = null
    private var disarmedLandedId: String? = null
    private var problemCreatedAtMs: Long? = null
    private var problemTarget: String? = null
    private data class SavedProblem(
        val problem: Problem,
        val recoveryId: String?,
        val createdAtMs: Long?,
        val target: String?,
    )
    private var priorSavedProblem: SavedProblem? = null
    private var opened: DictationRun? = null
    private var starting: Job? = null
    private var sampling: Job? = null
    private var listeningAhead: Job? = null
    private var writing: Job? = null
    private var retrying: Job? = null

    /** How a recording that failed once goes on, for his error reports. */
    enum class Settled(val code: String) {
        Failed("failed"),
        RecoveredByItself("recovered_by_itself"),
        RecoveredByRetry("recovered_by_retry"),
        RetryFailed("retry_failed"),
    }

    var settled: ((Settled) -> Unit)? = null

    /** It records, writes, or tries a saved recording again by itself: leaving its field must not end it. */
    val isUnfinished: Boolean
        get() = _state.value.phase != Phase.Rest || _state.value.problem?.passesByItself == true

    fun configure(target: Target, suspending: Boolean = true) {
        if (suspending) suspend(clearProblem = true)
        this.target = target
    }

    fun tap() {
        when (_state.value.phase) {
            Phase.Rest -> start()
            Phase.Starting, Phase.Listening -> pause()
            Phase.Writing -> Unit
        }
    }

    fun start() {
        if (_state.value.phase != Phase.Rest) return
        recordingTarget = recoveryTarget
        retrying?.cancel()
        val current = ++run
        val existingProblem = _state.value.problem
        priorSavedProblem = if (existingProblem?.hasSavedAudio == true) {
            SavedProblem(existingProblem, _state.value.activeRecoveryId, problemCreatedAtMs, problemTarget)
        } else null
        val refused = isPermissionRefused()
        runStartedMs = nowMs()
        sendDestination = null
        problemCreatedAtMs = null
        problemTarget = null
        if (refused) {
            priorSavedProblem = null
            _state.update {
                it.copy(
                    problem = Problem.Refused,
                    levels = emptyList(),
                    isSending = false,
                    isRefused = true,
                    activeRecoveryId = null,
                )
            }
            return
        }
        _state.update {
            it.copy(
                phase = Phase.Starting,
                problem = null,
                heardSoFar = null,
                levels = emptyList(),
                isSending = false,
                isRefused = false,
                activeRecoveryId = null,
            )
        }
        val ended: () -> Unit = { if (run == current) pause() }
        starting = scope.launch {
            try {
                val active = begin(ended)
                if (run != current) {
                    withContext(NonCancellable) {
                        runCatching { active.finish() }
                    }
                    // An interrupted tap-start deletes its own aborted clip so it never shadows an earlier saved one;
                    // a pairing reset preserves captured PCM.
                    if (abortedRuns.remove(current)) {
                        active.recoveryId?.let { recoveryStore?.delete(it) }
                    }
                    return@launch
                }
                opened = active
                if (_state.value.phase == Phase.Starting) {
                    _state.update {
                        it.copy(
                            phase = Phase.Listening,
                            activeRecoveryId = active.recoveryId,
                        )
                    }
                    startSampling(current)
                    startListenAhead(active, current)
                } else {
                    _state.update { it.copy(activeRecoveryId = active.recoveryId) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                if (run != current) return@launch
                val problem = (e as? DictationStartException)?.let { Problem.of(it.failure) } ?: Problem.NotStarted
                sendDestination = null
                _state.update {
                    it.copy(
                        phase = Phase.Rest,
                        problem = problem,
                        isSending = false,
                        isRefused = isPermissionRefused(),
                    )
                }
            }
        }
    }

    fun stop(atMs: Long = nowMs()) {
        val phase = _state.value.phase
        if (phase != Phase.Starting && phase != Phase.Listening) return
        if (atMs - runStartedMs >= SHORTEST_MS) {
            pause()
            return
        }
        if (opened != null) {
            _state.value.activeRecoveryId?.let { recoveryStore?.delete(it) }
            _state.update { it.copy(activeRecoveryId = null) }
        }
        stopTasks()
    }

    fun pause() {
        val phase = _state.value.phase
        if (phase != Phase.Starting && phase != Phase.Listening) return
        priorSavedProblem = null
        val current = run
        _state.update { it.copy(phase = Phase.Writing) }
        listeningAhead?.cancel()
        listeningAhead = null
        sampling?.cancel()
        val pendingStart = starting
        writing = scope.launch {
            pendingStart?.join()
            val audio = closed(current) ?: return@launch
            if (run == current) write(audio, current, isRetry = false)
        }
    }

    fun send(destination: String? = null) {
        val phase = _state.value.phase
        if (phase != Phase.Starting && phase != Phase.Listening) return
        sendDestination = destination ?: liveDestination?.invoke()
        _state.update { it.copy(isSending = true) }
        pause()
    }

    /** Cancels a pending auto-send (e.g. `Matter -> Thread`) while letting the active dictation land its words. */
    fun disarmSend() {
        sendDestination = null
        val landed = _state.value.landed
        if (landed != null && lastConsumedLandedId != landed.id) disarmedLandedId = landed.id
        _state.update { it.copy(isSending = false) }
    }

    fun shouldSend(landed: Landed, to: Target = target): Boolean =
        disarmedLandedId != landed.id && landed.shouldSend(to, currentDestination = liveDestination?.invoke())

    /** Claims `landed` once so overlapping composers never insert or send duplicate words. */
    fun claimLanded(landed: Landed): Boolean {
        if (lastConsumedLandedId == landed.id) return false
        lastConsumedLandedId = landed.id
        return true
    }

    /** Explicit user cancel or discard: deletes all pending recovery files for this target and clears problems. */
    fun cancel() {
        priorSavedProblem = null
        problemCreatedAtMs = null
        problemTarget = null
        _state.value.activeRecoveryId?.let { recoveryStore?.delete(it) }
        recoveryTarget?.let { target ->
            listOfNotNull(target, earlierRecoveryTarget(target)).forEach { recoveryStore?.deleteAll(it) }
        }
        onCancel?.invoke()
        _state.update { it.copy(problem = null, activeRecoveryId = null) }
        stopTasks()
    }

    /** Aborts a tap-start interrupted by the system (`takenAway()`), deleting only this run's own clip and restoring
     * any Retry banner that was visible before the tap. */
    fun abortInterruptedStart() {
        val phase = _state.value.phase
        if (phase != Phase.Starting && phase != Phase.Listening) return
        abortedRuns.add(run)
        if (opened != null) {
            _state.value.activeRecoveryId?.let { recoveryStore?.delete(it) }
        }
        // Let an in-flight `begin()` finish so its `run != current` cleanup closes and deletes its own recovery clip.
        stopTasks(cancelStarting = false)
        val saved = priorSavedProblem
        priorSavedProblem = null
        if (saved != null) {
            problemCreatedAtMs = saved.createdAtMs
            problemTarget = saved.target
            _state.update { it.copy(problem = saved.problem, activeRecoveryId = saved.recoveryId) }
        } else {
            _state.update { it.copy(activeRecoveryId = null) }
        }
    }

    /** Suspends active capture on navigation WITHOUT deleting unlanded recovery audio on disk. */
    fun suspend(clearProblem: Boolean = false) {
        if (clearProblem) {
            priorSavedProblem = null
            problemCreatedAtMs = null
            problemTarget = null
            _state.update { it.copy(problem = null, activeRecoveryId = null) }
        }
        stopTasks()
    }

    /** Pairing ended or switched: stops everything, clears in-memory UI state, and keeps unlanded audio on disk. */
    fun onPairingChanged() {
        stopTasks()
        lastConsumedLandedId = null
        disarmedLandedId = null
        priorSavedProblem = null
        problemCreatedAtMs = null
        problemTarget = null
        _state.value = Snapshot(isRefused = isPermissionRefused())
    }

    /** Deletes on-disk recovery audio ONLY after `landed.words` confirmed insertion into the destination draft. */
    fun confirmLanded(recoveryId: String?) {
        priorSavedProblem = null
        if (recoveryId == null) return
        recoveryStore?.delete(recoveryId)
        if (_state.value.activeRecoveryId == recoveryId) {
            problemCreatedAtMs = null
            problemTarget = null
            _state.update { it.copy(activeRecoveryId = null) }
        }
    }

    /** Drops an in-memory saved-audio problem once it has aged past `DictationRecoveryStore.KEPT_FOR_MILLIS` (7 days). */
    fun pruneExpiredProblem() {
        val problem = _state.value.problem ?: return
        if (!problem.hasSavedAudio) return
        val createdAt = problemCreatedAtMs ?: return
        if (nowMs() - createdAt <= DictationRecoveryStore.KEPT_FOR_MILLIS) return
        _state.value.activeRecoveryId?.let { recoveryStore?.delete(it) }
        problemCreatedAtMs = null
        problemTarget = null
        _state.update { it.copy(problem = null, activeRecoveryId = null) }
    }

    /** Surfaces unlanded recovery audio after relaunch or target switch without ever auto-uploading it. */
    fun restorePendingRecovery(id: String, pcm: ByteArray, createdAtMs: Long? = null) {
        if (_state.value.phase != Phase.Rest || _state.value.problem != null || pcm.isEmpty()) return
        val recordedAt = createdAtMs ?: nowMs()
        if (nowMs() - recordedAt > DictationRecoveryStore.KEPT_FOR_MILLIS) {
            recoveryStore?.delete(id)
            return
        }
        problemCreatedAtMs = recordedAt
        problemTarget = recoveryTarget
        _state.update { it.copy(activeRecoveryId = id, problem = Problem.NotWrittenRetry(pcm)) }
    }

    /** Back from Android's Settings: a refusal lifted there no longer shows. No microphone opens before his tap. */
    fun recheckPermission() {
        if (isPermissionRefused()) return
        _state.update { it.copy(problem = it.problem.takeIf { problem -> problem != Problem.Refused }, isRefused = false) }
    }

    fun clearUnsure() {
        if (_state.value.problem == Problem.Unsure) _state.update { it.copy(problem = null) }
    }

    fun markUnsure() {
        if (_state.value.phase == Phase.Rest) _state.update { it.copy(problem = Problem.Unsure) }
    }

    // Ordinary fields can follow navigation. Crossing a card answer or a draft edit pins both success and retry: words
    // said to change a draft never land among those he can send.
    private val transcriptTarget: String?
        get() = if (isPinnedTarget(recordingTarget) || isPinnedTarget(recoveryTarget)) {
            recordingTarget
        } else recoveryTarget

    fun fix(openSettings: () -> Unit) {
        pruneExpiredProblem()
        if (problemTarget != null && problemTarget != recoveryTarget &&
            problemTarget != transcriptTarget && !isPinnedTarget(problemTarget)
        ) {
            problemCreatedAtMs = null
            problemTarget = null
            _state.update { it.copy(problem = null, activeRecoveryId = null) }
            return
        }
        val savedAudio = when (val p = _state.value.problem) {
            is Problem.Saved -> p.audio
            Problem.NotWritten -> { start(); return }
            Problem.Refused -> { openSettings(); return }
            else -> return
        }
        if (_state.value.phase != Phase.Rest) return
        retrying?.cancel()
        priorSavedProblem = null
        recordingTarget = problemTarget
        val current = ++run
        _state.update { it.copy(phase = Phase.Writing, problem = null) }
        writing = scope.launch { write(savedAudio, current, isRetry = true) }
    }

    private suspend fun closed(current: Int): ByteArray? {
        if (run != current) return null
        val active = opened ?: return null
        opened = null
        return try {
            val audio = withTimeout(answerTimeoutMs) { active.finish() }
            if (run == current) audio else null
        } catch (_: TimeoutCancellationException) {
            currentCoroutineContext().ensureActive()
            if (run == current) {
                val pcm = loadActiveRecoveryPcm()
                fail(if (pcm != null) Problem.NotWrittenRetry(pcm) else Problem.NotWritten)
            }
            null
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            if (run == current) {
                val pcm = loadActiveRecoveryPcm()
                fail(if (pcm != null) Problem.NotWrittenRetry(pcm) else Problem.NotWritten)
            }
            null
        }
    }

    private suspend fun write(audio: ByteArray, current: Int, isRetry: Boolean) {
        if (run != current) return
        try {
            val written = withTimeout(answerTimeoutMs) { transcribe(audio) }
            if (run != current) return
            land(written, audio, isRetry)
        } catch (_: TimeoutCancellationException) {
            currentCoroutineContext().ensureActive()
            if (run == current) fail(Problem.NotWrittenRetry(audio))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            if (run == current) fail(Problem.forFailure(e, audio))
        }
        if (run != current) return
        if (_state.value.problem is Problem.Saved) {
            settled?.invoke(if (isRetry) Settled.RetryFailed else Settled.Failed)
        } else if (isRetry) {
            settled?.invoke(Settled.RecoveredByRetry)
        }
    }

    /**
     * While his line says Life keeps trying, it does: the same recording goes again, less and less often, and its words
     * land without a Send. Leaving the field, a new recording, Try again or Discard ends it, or `OWN_TRIES` without
     * words: the recording then waits for Try again.
     */
    private fun keepTrying(problem: Problem.Saved, current: Int) {
        fun isStillTrying() = run == current && _state.value.phase == Phase.Rest && _state.value.problem === problem
        retrying = scope.launch {
            for (attempt in 0 until OWN_TRIES) {
                delay(retryWaitMs(attempt))
                if (!isStillTrying()) return@launch
                try {
                    val written = withTimeout(answerTimeoutMs) { transcribe(problem.audio) }
                    if (!isStillTrying()) return@launch
                    recordingTarget = problemTarget
                    land(written, problem.audio, isRetry = true)
                    settled?.invoke(if (_state.value.problem is Problem.Saved) Settled.RetryFailed else Settled.RecoveredByItself)
                    return@launch
                } catch (_: TimeoutCancellationException) {
                    currentCoroutineContext().ensureActive()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    if (!isStillTrying()) return@launch
                    val next = Problem.forFailure(e, problem.audio)
                    if (!next.passesByItself) {
                        fail(next)
                        settled?.invoke(Settled.RetryFailed)
                        return@launch
                    }
                }
            }
            if (!isStillTrying()) return@launch
            fail(Problem.NotWrittenRetry(problem.audio))
            settled?.invoke(Settled.RetryFailed)
        }
    }

    private fun land(written: Written, audio: ByteArray, isRetry: Boolean) {
        if (target == Target.Composer && written.text.trim().isEmpty()) {
            if (!isRetry && audio.size < QUIETLY_DROPPED_BYTES && recoveryStore?.isIncomplete(_state.value.activeRecoveryId) != true) {
                _state.value.activeRecoveryId?.let { recoveryStore?.delete(it) }
                sendDestination = null
                _state.update { it.copy(phase = Phase.Rest, isSending = false, activeRecoveryId = null) }
                return
            }
            fail(if (audio.isEmpty()) Problem.NotWritten else Problem.NothingHeard(audio))
            return
        }
        val armed = _state.value.isSending && !written.isUnsure
        val landed = Landed(
            words = written.text,
            isUnsure = written.isUnsure,
            recoveryId = _state.value.activeRecoveryId,
            sendDestination = if (armed) sendDestination else null,
            sends = armed,
            recoveryTarget = transcriptTarget,
            isSendAsked = _state.value.isSending,
        )
        sendDestination = null
        problemCreatedAtMs = null
        problemTarget = null
        _state.update {
            it.copy(
                phase = Phase.Rest,
                landed = landed,
                problem = if (written.isUnsure) Problem.Unsure else null,
                isSending = false,
            )
        }
    }

    private fun fail(problem: Problem) {
        sendDestination = null
        if (problem.hasSavedAudio) {
            if (problemCreatedAtMs == null) problemCreatedAtMs = nowMs()
            problemTarget = transcriptTarget
        } else {
            problemCreatedAtMs = null
            problemTarget = null
        }
        _state.update { it.copy(phase = Phase.Rest, problem = problem, isSending = false) }
        if (problem is Problem.Saved && problem.passesByItself) keepTrying(problem, run)
    }

    internal fun localPcm(audio: ByteArray): ByteArray? {
        if (!DictationCapture.isOggAudio(audio)) return audio.takeIf { it.isNotEmpty() }
        // Only prefer the recovery copy to complete encoded audio if every write succeeded.
        if (recoveryStore?.isIncomplete(_state.value.activeRecoveryId) == true) return null
        return loadActiveRecoveryPcm()
    }

    private fun loadActiveRecoveryPcm(): ByteArray? {
        val id = _state.value.activeRecoveryId ?: return null
        val store = recoveryStore ?: return null
        return runCatching { store.loadPcm(id) }.getOrNull()?.takeIf { it.isNotEmpty() }
    }

    private fun startSampling(current: Int) {
        sampling = scope.launch {
            var last = 0.0
            while (run == current) {
                val raw = opened?.level?.invoke() ?: return@launch
                last = bar(raw, last)
                _state.update { it.copy(levels = (it.levels + last).takeLast(SAMPLES_KEPT)) }
                delay(sampleEveryMs)
            }
        }
    }

    private fun startListenAhead(active: DictationRun, current: Int) {
        val ahead = listenAhead ?: return
        val stable = StablePreview()
        val audioSoFar = active.audioSoFar ?: return
        listeningAhead = scope.launch {
            var pause = aheadEveryMs
            while (run == current && _state.value.phase == Phase.Listening) {
                delay(pause)
                val asked = System.nanoTime()
                if (run != current || _state.value.phase != Phase.Listening) return@launch
                // Encodes the recording so far: never on the thread that draws.
                val heard = withContext(Dispatchers.Default) { runCatching { audioSoFar() }.getOrNull() } ?: continue
                try {
                    val words = ahead(heard)?.trim()
                    if (run == current && !words.isNullOrEmpty()) {
                        stable.ingest(words)
                        _state.update { it.copy(heardSoFar = stable.shown) }
                    }
                    // A long recording takes longer to encode and hear: never busier than half the time.
                    pause = maxOf(aheadEveryMs, (System.nanoTime() - asked) / 1_000_000)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Throwable) {
                    // Best-effort preview: the next tick or final send tries again.
                }
            }
        }
    }

    internal fun currentTimeMs(): Long = nowMs()

    private fun stopTasks(cancelStarting: Boolean = true) {
        listeningAhead?.cancel()
        listeningAhead = null
        retrying?.cancel()
        retrying = null
        if (_state.value.phase == Phase.Rest) return
        run++
        sampling?.cancel()
        writing?.cancel()
        if (cancelStarting) starting?.cancel()
        val active = opened
        opened = null
        starting = null
        sampling = null
        writing = null
        sendDestination = null
        if (active != null) {
            scope.launch { runCatching { active.finish() } }
        }
        _state.update { it.copy(phase = Phase.Rest, isSending = false) }
    }

    companion object {
        const val SAMPLE_EVERY_MS = 60L
        const val AHEAD_EVERY_MS = 1_000L
        const val ANSWER_TIMEOUT_MS = 120_000L
        const val SAMPLES_KEPT = 120
        /** How many times a saved recording goes again by itself: about 17 minutes of them. */
        const val OWN_TRIES = 20
        const val SHORTEST_MS = 500L
        private const val QUIETLY_DROPPED_BYTES = 16_000

        /** Log-scale RMS bar in `[0, 1]` rising immediately and decaying by at most half per sample. */
        fun bar(level: Float, after: Double): Double {
            val heard = min(max((20.0 * log10(max(level.toDouble(), 1e-6)) + 60.0) / 40.0, 0.0), 1.0)
            return max(heard, after / 2.0)
        }
    }
}

/** Whether words said for this field belong to it alone: a card's answer, or a draft he changes. */
internal fun isPinnedTarget(target: String?): Boolean =
    target != null && listOf("answer:", "draft-edit:", "draft-revise:").any(target::startsWith)
