package com.ericedouard.life.voice

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Persists the owner's remembered playback speed (`playback.clipSpeed`). */
interface SpeedPreference {
    var speed: Float
}

/** Platform audio playback backend swapped out in JVM tests. */
interface AudioBackend {
    val positionSeconds: Double
    val durationSeconds: Double?
    val isPlaying: Boolean
    val outputLatencySeconds: Double

    fun loadBytes(bytes: ByteArray, rate: Float, onCompleted: () -> Unit): Boolean
    fun loadFile(file: File, startSeconds: Double, lengthSeconds: Double?, rate: Float, onCompleted: () -> Unit): Boolean
    fun start(): Boolean
    fun pause()
    fun seekTo(seconds: Double)
    fun setRate(rate: Float)
    fun setFocusLost(onLost: () -> Unit) {}
    fun setSeekComplete(onLanded: (Double) -> Unit) {}
    fun setRouteChanged(onChanged: () -> Unit) {}
    /** The active output device(s) routed by this backend while playing, when known. */
    fun activeOutputs(): List<OutputPort>? = null
    fun release()
}

/** Watches audio output routes selected for media speech (speaker, wired headphones, Bluetooth class). */
interface AudioRouteMonitor {
    fun outputs(): List<OutputPort>
    fun watch(onChanged: () -> Unit): () -> Unit
}

/**
 * The app's one shared audio player (ported from `PlaybackStore.swift`): replaces `ClipPlayer` and will be reused by
 * cited recordings (T6b), voices to name (T6c), owner voice confirmation (T6d), and chat voice notes (M2).
 *
 * Guarantees:
 * - One sound at a time app-wide (transient audio focus).
 * - Out-loud playback durably persists its 30 s reservation in `QuietRangeOutbox` (atomic fsync on disk) **before** audio
 *   starts, renewing every 15 s locally without posting the 30 s range to the append-only server yet.
 * - On stop/pause/close, replaces that same `id` with `(start-2s, now+2s, finalized = true)` and immediately posts to
 *   `POST /quiet-ranges` (removing on 200 or non-retryable 4xx).
 * - On startup/init and before pendant audio uploads (`Uploader.upload`), flushes finalized OR abandoned/expired entries
 *   (including stale `sessionId` from a crashed previous process) so zero room audio is ever transcribed unmuted.
 * - Splits spans into <= 10-minute pieces with deterministic idempotent UUIDs.
 * - Voice-pairing change stops playback immediately and clears quiet state without writing to the new pairing.
 */
class PlaybackStore(
    private val backend: AudioBackend,
    private val routes: AudioRouteMonitor,
    private val quietWriter: QuietRangeWriter,
    /** Identity of the **voice server** pairing (NOT the Life connector pairing); null when unpaired. */
    private val pairingId: () -> String?,
    private val scope: CoroutineScope,
    private val speeds: SpeedPreference = MemorySpeedPreference(),
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val sleepMs: suspend (Long) -> Unit = { delay(it) },
    private val quietOutbox: QuietRangeOutbox = MemoryQuietRangeOutbox(),
    private val sessionId: String = FileQuietRangeOutbox.PROCESS_SESSION_ID,
) {
    /** Whether audio is actively playing right now. */
    var isPlaying by mutableStateOf(false)
        private set

    /** The caller's id for the active sound; null once stopped. */
    var playingID by mutableStateOf<String?>(null)
        private set

    /** The caller's id for a start waiting on its quiet confirmation; null once started, failed, or stopped. */
    var pendingID by mutableStateOf<String?>(null)
        private set

    /** Active item length in seconds when known. */
    var duration by mutableStateOf<Double?>(null)
        private set

    /** Player clock in seconds; keeps its split when paused. */
    var position by mutableDoubleStateOf(0.0)
        private set

    /** Player position minus output latency, clamped to `seekStart`, so highlighted words match what is heard. */
    val heardPosition: Double get() = maxOf(position - backend.outputLatencySeconds, seekStart)

    /** Active item's rate (reset to 1× on stop or switching recording). */
    var rate by mutableFloatStateOf(1f)
        private set

    /** Remembered speed preference across clips (`playback.clipSpeed`). */
    val preferredSpeed: Float get() = speeds.speed

    /** Whether the Pendant currently hears this phone's playback. */
    val isHeardByPendant: Boolean get() = quiet.openedAt != null

    /** The local replaceable quiet reservation (matches Swift's `LibraryStore` 30 s window, shortened on close). */
    var localQuietReservation: QuietSpan? = null
        private set

    private var seekStart = 0.0
    private var spanEndSeconds: Double? = null
    private var onEnded: (() -> Unit)? = null
    private var quiet = PlaybackQuiet()
    private var quietScopeId = ""
    private var quietPairing: String? = null
    private var confirmedQuietUntilMs: Long? = null
    private var confirmedQuietPairing: String? = null
    private var pendingQuiet: PendingQuiet? = null
    private var refreshJob: Job? = null
    private var positionJob: Job? = null
    private var quietJob: Job? = null
    private var generation = 0L
    private val deadline = SpeechDeadline(scope, nowMs, sleepMs)
    private val stopWatchingRoutes: () -> Unit = routes.watch(::onRouteChanged)

    private class PendingQuiet(val generation: Long, val pairing: String, val deferred: CompletableDeferred<Boolean>)

    init {
        backend.setFocusLost(::stop)
        backend.setSeekComplete { landed ->
            if (playingID != null) {
                val bounded = spanEndSeconds?.let { minOf(landed, it) } ?: landed
                seekStart = bounded
                position = bounded
            }
        }
        backend.setRouteChanged(::onRouteChanged)
        // Flush any finalized or crashed/abandoned reservations left from an earlier process.
        val activePairing = pairingId()
        if (activePairing != null) {
            scope.launch { quietOutbox.flushDue(activePairing, nowMs(), sessionId, quietWriter) }
        }
    }

    /** Plays in-memory audio bytes (e.g. an owner-voice WAV clip or chat voice note); nothing is written to disk. */
    suspend fun playBytes(
        id: String,
        bytes: ByteArray,
        applyPreferredSpeed: Boolean = false,
        onEnd: (() -> Unit)? = null,
    ): Boolean = begin(id = id, applyPreferredSpeed = applyPreferredSpeed, onEnd = onEnd) { activeRate, done ->
        backend.loadBytes(bytes, activeRate, done)
    }

    /** Plays a file span from `startSeconds` for `lengthSeconds` (optional). */
    suspend fun playFile(
        id: String,
        file: File,
        startSeconds: Double = 0.0,
        lengthSeconds: Double? = null,
        applyPreferredSpeed: Boolean = false,
        onEnd: (() -> Unit)? = null,
    ): Boolean = begin(
        id = id,
        applyPreferredSpeed = applyPreferredSpeed,
        onEnd = onEnd,
        spanEnd = lengthSeconds?.let { startSeconds + maxOf(0.0, it) },
    ) { activeRate, done ->
        backend.loadFile(file, startSeconds, lengthSeconds, activeRate, done).also {
            if (it) {
                position = startSeconds
                seekStart = startSeconds
            }
        }
    }

    private suspend fun begin(
        id: String,
        applyPreferredSpeed: Boolean,
        onEnd: (() -> Unit)?,
        spanEnd: Double? = null,
        load: (Float, () -> Unit) -> Boolean,
    ): Boolean {
        val currentPairing = pairingId()
        val isSame = playingID == id
        val previousRate = rate
        stop()
        val mine = ++generation
        pendingID = id
        val targetRate = if (isSame) previousRate else if (applyPreferredSpeed) SpeedPill.normalized(speeds.speed) else 1f
        val outLoud = PlaybackQuiet.isOutLoud(currentOutputs())
        // Quiet write MUST be confirmed before a single sample leaves the speaker.
        if (outLoud) {
            if (!ensureQuietConfirmed(mine, currentPairing)) {
                if (mine == generation) pendingID = null
                return false
            }
        }
        if (mine != generation || pairingId() != currentPairing) {
            if (mine == generation) pendingID = null
            if (currentPairing != null && pairingId() != currentPairing) forget() else closeQuietIfOpen()
            return false
        }
        val loaded = load(targetRate) { completeNaturally(mine) }
        if (!loaded || mine != generation || pairingId() != currentPairing) {
            if (loaded) backend.release()
            if (mine == generation) pendingID = null
            if (currentPairing != null && pairingId() != currentPairing) forget() else closeQuietIfOpen()
            return false
        }
        rate = targetRate
        playingID = id
        pendingID = null
        spanEndSeconds = spanEnd
        duration = backend.durationSeconds
        onEnded = onEnd
        if (!backend.start()) {
            stop()
            return false
        }
        isPlaying = true
        if (PlaybackQuiet.isOutLoud(currentOutputs()) && quiet.openedAt != null) startQuietRefresh(mine)
        startPositionWatch(mine)
        return true
    }

    /** Holds playback where it is: `playingID`, `position`, and `rate` stay. Closes any open quiet span. */
    fun pause() {
        if (!isPlaying) return
        backend.pause()
        isPlaying = false
        positionJob?.cancel()
        positionJob = null
        refreshJob?.cancel()
        refreshJob = null
        deadline.cancel()
        clearPendingQuiet()
        closeQuietIfOpen()
    }

    /** Resumes from where `pause()` held it; coalesces concurrent resumes around the quiet confirmation. */
    suspend fun resume(): Boolean {
        val id = playingID ?: return false
        if (isPlaying) return true
        val mine = generation
        val currentPairing = pairingId()
        val outLoud = PlaybackQuiet.isOutLoud(currentOutputs())
        if (outLoud && !ensureQuietConfirmed(mine, currentPairing)) return false
        if (mine != generation || playingID != id) {
            closeQuietIfOpen()
            return false
        }
        if (currentPairing != null && pairingId() != currentPairing) {
            forget()
            return false
        }
        if (PlaybackQuiet.isOutLoud(currentOutputs()) && currentPairing != null && !isQuietConfirmedFor(currentPairing)) {
            return false
        }
        if (!backend.start()) {
            closeQuietIfOpen()
            return false
        }
        isPlaying = true
        if (PlaybackQuiet.isOutLoud(currentOutputs()) && quiet.openedAt != null) startQuietRefresh(mine)
        startPositionWatch(mine)
        return true
    }

    /** Exact seek: updates `position` and `seekStart` before the player lands; reconciled on `onSeekComplete`. */
    fun seek(toSeconds: Double) {
        val clamped = maxOf(0.0, spanEndSeconds?.let { minOf(toSeconds, it) } ?: toSeconds)
        position = clamped
        seekStart = clamped
        backend.seekTo(clamped)
    }

    /** Sets playback speed for the active recording and saves it as the preferred speed (`playback.clipSpeed`). */
    fun chooseRate(newRate: Float) {
        val normalized = SpeedPill.normalized(newRate)
        speeds.speed = normalized
        rate = normalized
        if (playingID != null) backend.setRate(normalized)
    }

    /** Stops playback (or a pending start) immediately, resets state and rate, and closes any open quiet span. */
    fun stop() {
        generation++
        pendingID = null
        onEnded = null
        positionJob?.cancel()
        positionJob = null
        refreshJob?.cancel()
        refreshJob = null
        deadline.cancel()
        clearPendingQuiet()
        backend.release()
        isPlaying = false
        playingID = null
        duration = null
        position = 0.0
        seekStart = 0.0
        spanEndSeconds = null
        rate = 1f
        closeQuietIfOpen()
    }

    /** Stops playback or a pending start if it belongs to `id`. */
    fun stopIf(id: String) {
        if (playingID == id || pendingID == id) stop()
    }

    /** Stops playback or a pending start if it belongs to any id in `ids`. */
    fun stopAnyOf(ids: Collection<String>) {
        if (playingID in ids || pendingID in ids) stop()
    }

    /** Called on voice-pairing change or unpair: stops audio and drops quiet state without sending to the new pairing. */
    fun forget() {
        generation++
        pendingID = null
        onEnded = null
        positionJob?.cancel()
        positionJob = null
        refreshJob?.cancel()
        refreshJob = null
        deadline.cancel()
        clearPendingQuiet()
        quietJob?.cancel()
        quietJob = null
        backend.release()
        isPlaying = false
        playingID = null
        duration = null
        position = 0.0
        seekStart = 0.0
        spanEndSeconds = null
        rate = 1f
        quiet.reset()
        localQuietReservation = null
        quietPairing = null
        quietScopeId = ""
        scope.launch { quietOutbox.clear() }
    }

    /** Call when the route monitor is no longer needed (tests / teardown). */
    fun close() {
        stop()
        stopWatchingRoutes()
    }

    /** Responds immediately to route changes mid-playback (speaker <-> headphones). */
    fun onRouteChanged() {
        if (!isPlaying) return
        val outLoud = PlaybackQuiet.isOutLoud(currentOutputs())
        if (outLoud && quiet.openedAt == null) {
            val mine = generation
            val currentPairing = pairingId()
            // Pause briefly until the new out-loud quiet span is confirmed on the server.
            backend.pause()
            scope.launch {
                val ok = ensureQuietConfirmed(mine, currentPairing)
                if (mine != generation || !isPlaying) return@launch
                if (currentPairing != null && pairingId() != currentPairing) {
                    forget()
                    return@launch
                }
                if (!PlaybackQuiet.isOutLoud(currentOutputs())) {
                    closeQuietIfOpen()
                    if (!backend.start()) stop()
                    return@launch
                }
                if (ok && backend.start()) {
                    if (quiet.openedAt != null) startQuietRefresh(mine)
                } else {
                    stop()
                }
            }
        } else if (!outLoud && quiet.openedAt != null) {
            refreshJob?.cancel()
            refreshJob = null
            deadline.cancel()
            clearPendingQuiet()
            closeQuietIfOpen()
        }
    }

    private fun currentOutputs(): List<OutputPort> =
        backend.activeOutputs()?.takeIf { it.isNotEmpty() } ?: routes.outputs()

    private fun isQuietConfirmedFor(expectedPairing: String): Boolean {
        val until = confirmedQuietUntilMs ?: return false
        return quiet.openedAt != null && confirmedQuietPairing == expectedPairing && nowMs() < until
    }

    private fun clearPendingQuiet() {
        pendingQuiet?.deferred?.complete(false)
        pendingQuiet = null
        confirmedQuietUntilMs = null
        confirmedQuietPairing = null
    }

    private fun completeNaturally(mine: Long) {
        if (mine != generation) return
        val done = onEnded
        stop()
        done?.invoke()
    }

    /**
     * Ensures an unexpired quiet confirmation exists for `expectedPairing` before any sample plays out loud.
     * Concurrent callers coalesce onto the in-flight `PendingQuiet.deferred` and never bypass an unconfirmed POST.
     */
    private suspend fun ensureQuietConfirmed(mine: Long, expectedPairing: String?): Boolean {
        if (expectedPairing == null) return true
        if (isQuietConfirmedFor(expectedPairing)) return true
        val existing = pendingQuiet
        if (existing != null && existing.generation == mine && existing.pairing == expectedPairing) {
            val ok = existing.deferred.await()
            return ok && mine == generation && pairingId() == expectedPairing && isQuietConfirmedFor(expectedPairing)
        }
        val deferred = CompletableDeferred<Boolean>()
        val pending = PendingQuiet(mine, expectedPairing, deferred)
        pendingQuiet = pending
        var ok = false
        try {
            val now = nowMs()
            val update = quiet.update(outLoud = true, isPlaying = true, isSpeaking = false, atMs = now)
                ?: return false
            localQuietReservation = update.span
            val scopeId = UUID.randomUUID().toString().lowercase()
            quietScopeId = scopeId
            quietPairing = expectedPairing
            // Persist the 30 s reservation locally on disk (atomic fsync); do NOT post it to the append-only server yet.
            val entry = QuietRangeEntry(
                id = scopeId,
                pairingId = expectedPairing,
                startMs = update.span.startMs,
                endMs = update.span.endMs,
                finalized = false,
                sessionId = sessionId,
            )
            val saved = quietOutbox.save(entry)
            if (quietScopeId != scopeId || pendingQuiet !== pending) return false
            if (!saved || mine != generation || pairingId() != expectedPairing) {
                quiet.reset()
                localQuietReservation = null
                quietPairing = null
                quietScopeId = ""
                if (saved) scope.launch { quietOutbox.remove(scopeId) }
                return false
            }
            val stopAt = update.span.endMs - PlaybackQuiet.PADDING_MS
            confirmedQuietUntilMs = stopAt
            confirmedQuietPairing = expectedPairing
            deadline.saved(stopAt) { if (mine == generation) stop() }
            ok = mine == generation && isQuietConfirmedFor(expectedPairing)
            return ok
        } finally {
            if (pendingQuiet === pending) pendingQuiet = null
            deferred.complete(ok)
        }
    }

    private fun startQuietRefresh(mine: Long) {
        refreshJob?.cancel()
        refreshJob = scope.launch {
            while (mine == generation && isPlaying && quiet.openedAt != null) {
                sleepMs(PlaybackQuiet.REFRESH_MS)
                if (mine != generation || !isPlaying || quiet.openedAt == null) break
                val now = nowMs()
                val update = quiet.update(outLoud = true, isPlaying = true, isSpeaking = false, atMs = now) ?: continue
                val targetPairing = quietPairing ?: continue
                if (pairingId() != targetPairing) {
                    forget()
                    break
                }
                localQuietReservation = update.span
                val entry = QuietRangeEntry(
                    id = quietScopeId,
                    pairingId = targetPairing,
                    startMs = update.span.startMs,
                    endMs = update.span.endMs,
                    finalized = false,
                    sessionId = sessionId,
                )
                val saved = quietOutbox.save(entry)
                if (mine != generation || !isPlaying || quiet.openedAt == null) break
                if (pairingId() != targetPairing) {
                    forget()
                    break
                }
                if (saved) {
                    val stopAt = update.span.endMs - PlaybackQuiet.PADDING_MS
                    confirmedQuietUntilMs = stopAt
                    confirmedQuietPairing = targetPairing
                    deadline.saved(stopAt) { if (mine == generation) stop() }
                }
            }
        }
    }

    private fun closeQuietIfOpen() {
        val now = nowMs()
        val update = quiet.update(outLoud = false, isPlaying = false, isSpeaking = false, atMs = now) ?: return
        val scopeId = quietScopeId
        val targetPairing = quietPairing
        localQuietReservation = update.span
        quietScopeId = ""
        quietPairing = null
        confirmedQuietUntilMs = null
        confirmedQuietPairing = null
        if (targetPairing == null || scopeId.isEmpty()) return
        val finalEntry = QuietRangeEntry(
            id = scopeId,
            pairingId = targetPairing,
            startMs = update.span.startMs,
            endMs = update.span.endMs,
            finalized = true,
            sessionId = sessionId,
        )
        val previous = quietJob
        quietJob = scope.launch {
            previous?.join()
            if (pairingId() != targetPairing) return@launch
            // Replace the same `id` with the shortened finalized span, then immediately attempt POST /quiet-ranges.
            quietOutbox.save(finalEntry)
            quietOutbox.flushEntry(finalEntry, quietWriter)
        }
    }

    private fun startPositionWatch(mine: Long) {
        positionJob?.cancel()
        positionJob = scope.launch {
            while (mine == generation && isPlaying) {
                val nowPos = maxOf(backend.positionSeconds, seekStart)
                val endAt = spanEndSeconds
                if (endAt != null && nowPos >= endAt) {
                    completeNaturally(mine)
                    break
                }
                position = nowPos
                if (duration == null) duration = backend.durationSeconds
                sleepMs(POSITION_POLL_MS)
            }
        }
    }

    companion object {
        private const val POSITION_POLL_MS = 33L
    }
}

private class MemorySpeedPreference : SpeedPreference {
    override var speed: Float = 1f
}
