package com.ericedouard.life.voice

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * Coordinates clip downloads and stale-tap cancellation for `ReadAlong` and `MatterEvidenceRow` so rapid taps or
 * pairing changes never let an earlier download hijack `Store.playback`.
 */
class RecordingPlayCoordinator(
    private val playback: PlaybackStore,
    private val clips: ClipAudio,
    private val pairingId: () -> String?,
) {
    private val generation = AtomicLong(0L)

    fun claim(): Long = generation.incrementAndGet()

    fun isCurrent(attempt: Long, expectedPairing: String?): Boolean =
        generation.get() == attempt && pairingId() == expectedPairing

    /**
     * Plays a `ReadAlongSource.Audio.Clip` from `atSeconds` into its passage on the shared `PlaybackStore`.
     * Already active for `source.playbackID`: seeks directly (and resumes if paused) without re-fetching.
     */
    suspend fun playClip(
        source: ReadAlongSource,
        atSeconds: Double,
        attempt: Long,
        expectedPairing: String?,
        speed: Float = 1f,
        isAlive: () -> Boolean = { true },
    ): Boolean {
        val clip = source.audio as? ReadAlongSource.Audio.Clip ?: return false
        val id = source.playbackID
        if (expectedPairing == null || !isAlive() || !isCurrent(attempt, expectedPairing)) return false
        val clampedOffset = atSeconds.coerceAtLeast(0.0).let { offset ->
            source.clipDurationSeconds?.let { minOf(offset, it) } ?: offset
        }
        val targetStart = clip.from + clampedOffset
        if (playback.playingID == id) {
            playback.seek(targetStart)
            return if (playback.isPlaying) true else playback.resume()
        }
        val holder = playback.playingID
        val file = clips.file(clip.jobId) ?: return false
        if (!isAlive() || !isCurrent(attempt, expectedPairing)) return false
        if (playback.playingID != null && playback.playingID != holder) return false
        val remaining = if (clip.to > clip.from) maxOf(0.0, clip.to - targetStart) else null
        val played = playback.playFile(
            id = id,
            file = file,
            startSeconds = targetStart,
            lengthSeconds = remaining,
            initialRate = speed,
        )
        if (played && (!isAlive() || !isCurrent(attempt, expectedPairing))) {
            playback.stopIf(id)
            return false
        }
        return played
    }

    /** Stops `id` only if owned by this player, and invalidates any in-flight download. */
    fun cancel(id: String? = null) {
        generation.incrementAndGet()
        if (id != null) playback.stopIf(id)
    }
}

/**
 * Pure-Kotlin state machine for `ConversationPlayer`: plays a recorded conversation's spans one after another on
 * the single shared `PlaybackStore`, fetching each job's clip as the previous ends, while honouring rapid taps,
 * pairing changes, and disposal.
 */
class ConversationPlaybackController(
    val conversationId: String,
    private val spans: List<RecordingSpan>,
    private val playback: PlaybackStore,
    private val clips: ClipAudio,
    private val pairingId: () -> String?,
    private val scope: CoroutineScope,
) {
    val playbackID: String = "conversation-${conversationId.lowercase()}"

    var isFetching by mutableStateOf(false)
        private set

    var failed by mutableStateOf(false)
        private set

    var currentSpanIndex by mutableStateOf(0)
        private set

    var speed by mutableStateOf(1f)
        private set

    private var fetchJob: Job? = null
    private var generation = 0L

    val isCurrent: Boolean get() = playback.playingID == playbackID
    val isPlaying: Boolean get() = isCurrent && playback.isPlaying
    val totalSeconds: Double get() = spans.sumOf { maxOf(0.0, it.end - it.start) }

    val elapsedSeconds: Double
        get() {
            if (!isCurrent || currentSpanIndex !in spans.indices) return 0.0
            val prefix = spans.take(currentSpanIndex).sumOf { maxOf(0.0, it.end - it.start) }
            val span = spans[currentSpanIndex]
            val spanLength = maxOf(0.0, span.end - span.start)
            val inSpan = (playback.position - span.start).coerceIn(0.0, spanLength)
            return (prefix + inSpan).coerceAtMost(totalSeconds)
        }

    fun toggle() {
        when {
            isPlaying -> playback.pause()
            isCurrent -> scope.launch { playback.resume() }
            else -> playFrom(0)
        }
    }

    fun seekTo(targetSeconds: Double) {
        val clamped = targetSeconds.coerceIn(0.0, totalSeconds)
        var offset = 0.0
        for ((index, span) in spans.withIndex()) {
            val spanLength = maxOf(0.0, span.end - span.start)
            if (clamped <= offset + spanLength || index == spans.lastIndex) {
                val inSpan = (clamped - offset).coerceIn(0.0, spanLength)
                if (isCurrent && currentSpanIndex == index) {
                    playback.seek(span.start + inSpan)
                } else {
                    playFrom(index, inSpan)
                }
                return
            }
            offset += spanLength
        }
    }

    fun playFrom(index: Int, offsetSeconds: Double = 0.0) {
        if (index !in spans.indices || isFetching) return
        val span = spans[index]
        val clampedOffset = offsetSeconds.coerceIn(0.0, maxOf(0.0, span.end - span.start))
        val holder = playback.playingID
        val expectedPairing = pairingId() ?: run {
            failed = true
            return
        }
        val mine = ++generation
        currentSpanIndex = index
        isFetching = true
        failed = false
        fetchJob?.cancel()
        fetchJob = scope.launch {
            try {
                val file = clips.file(span.jobId)
                if (mine != generation) return@launch
                // Never steal playback if the user switched to something else or re-paired while loading.
                if (pairingId() != expectedPairing) return@launch
                if (playback.playingID != null && playback.playingID != holder) return@launch
                if (file == null) {
                    failed = true
                    return@launch
                }
                val length = maxOf(0.0, span.end - span.start - clampedOffset)
                val played = playback.playFile(
                    id = playbackID,
                    file = file,
                    startSeconds = span.start + clampedOffset,
                    lengthSeconds = length,
                    initialRate = speed,
                    onEnd = {
                        if (mine == generation && pairingId() == expectedPairing && index + 1 in spans.indices) {
                            playFrom(index + 1)
                        }
                    },
                )
                if (mine != generation || pairingId() != expectedPairing) {
                    if (played) playback.stopIf(playbackID)
                    return@launch
                }
                if (!played) failed = true
            } finally {
                if (mine == generation) isFetching = false
            }
        }
    }

    fun chooseSpeed(next: Float) {
        speed = next
        if (isCurrent) playback.chooseRate(next)
    }

    fun dispose() {
        generation++
        fetchJob?.cancel()
        fetchJob = null
        isFetching = false
        playback.stopIf(playbackID)
    }
}
