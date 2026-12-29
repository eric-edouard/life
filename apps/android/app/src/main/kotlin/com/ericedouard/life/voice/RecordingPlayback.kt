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

    enum class PlayOutcome { Played, NotKept, Failed, Cancelled }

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
    ): Boolean = playClipResult(source, atSeconds, attempt, expectedPairing, speed, isAlive) == PlayOutcome.Played

    /** Same as [playClip], distinguishing 404 (`NotKept`, words-only recording) from transient failure. */
    suspend fun playClipResult(
        source: ReadAlongSource,
        atSeconds: Double,
        attempt: Long,
        expectedPairing: String?,
        speed: Float = 1f,
        isAlive: () -> Boolean = { true },
    ): PlayOutcome {
        val clip = source.audio as? ReadAlongSource.Audio.Clip ?: return PlayOutcome.Failed
        val id = source.playbackID
        if (expectedPairing == null || !isAlive() || !isCurrent(attempt, expectedPairing)) return PlayOutcome.Cancelled
        val clampedOffset = atSeconds.coerceAtLeast(0.0).let { offset ->
            source.clipDurationSeconds?.let { minOf(offset, it) } ?: offset
        }
        val targetStart = clip.from + clampedOffset
        if (playback.playingID == id) {
            playback.seek(targetStart)
            return if (playback.isPlaying || playback.resume()) PlayOutcome.Played else PlayOutcome.Failed
        }
        val holder = playback.playingID
        val file = when (val fetched = clips.fetch(clip.jobId)) {
            is ClipAudio.Result.Ready -> fetched.file
            ClipAudio.Result.NotKept -> return if (isAlive() && isCurrent(attempt, expectedPairing)) PlayOutcome.NotKept else PlayOutcome.Cancelled
            ClipAudio.Result.Failed -> return if (isAlive() && isCurrent(attempt, expectedPairing)) PlayOutcome.Failed else PlayOutcome.Cancelled
        }
        if (!isAlive() || !isCurrent(attempt, expectedPairing)) return PlayOutcome.Cancelled
        if (playback.playingID != null && playback.playingID != holder) return PlayOutcome.Cancelled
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
            return PlayOutcome.Cancelled
        }
        return if (played) PlayOutcome.Played else PlayOutcome.Failed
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

    var audioNotKept by mutableStateOf(false)
        private set

    var currentSpanIndex by mutableStateOf(0)
        private set

    var speed by mutableStateOf(1f)
        private set

    private var fetchJob: Job? = null
    private var generation = 0L

    val isCurrent: Boolean get() = playback.playingID == playbackID
    val isPlaying: Boolean get() = isCurrent && playback.isPlaying

    val totalDurationSeconds: Double get() = spans.sumOf { maxOf(0.0, it.end - it.start) }

    fun toggle() {
        if (audioNotKept) return
        when {
            isPlaying -> playback.pause()
            isCurrent -> scope.launch { playback.resume() }
            else -> playFrom(0)
        }
    }

    /** Seeks to `targetSeconds` within the conversation, cancelling any in-flight span fetch. */
    fun seek(targetSeconds: Double) {
        if (audioNotKept || spans.isEmpty()) return
        val clamped = targetSeconds.coerceIn(0.0, totalDurationSeconds)
        var remaining = clamped
        var targetIndex = spans.lastIndex
        var offsetInSpan = maxOf(0.0, spans[targetIndex].end - spans[targetIndex].start)
        for ((index, span) in spans.withIndex()) {
            val spanLength = maxOf(0.0, span.end - span.start)
            if (remaining <= spanLength || index == spans.lastIndex) {
                targetIndex = index
                offsetInSpan = minOf(remaining, spanLength)
                break
            }
            remaining -= spanLength
        }
        if (isCurrent && targetIndex == currentSpanIndex) {
            playback.seek(spans[targetIndex].start + offsetInSpan)
            if (!playback.isPlaying) scope.launch { playback.resume() }
            return
        }
        cancelFetch()
        playFrom(targetIndex, offsetInSpan)
    }

    /** Seeks directly to `startSeconds` inside the span for `jobId` (e.g. tapping a word in a turn). */
    fun playFromJob(jobId: String, startSeconds: Double) {
        if (audioNotKept || spans.isEmpty()) return
        val normalized = jobId.lowercase()
        val targetIndex = spans.indexOfFirst { it.jobId.lowercase() == normalized }
        if (targetIndex < 0) return
        val span = spans[targetIndex]
        val clampedStart = startSeconds.coerceIn(span.start, span.end)
        val offset = clampedStart - span.start
        if (isCurrent && targetIndex == currentSpanIndex) {
            playback.seek(clampedStart)
            if (!playback.isPlaying) scope.launch { playback.resume() }
            return
        }
        cancelFetch()
        playFrom(targetIndex, offset)
    }

    private fun cancelFetch() {
        generation++
        fetchJob?.cancel()
        fetchJob = null
        isFetching = false
    }

    fun playFrom(index: Int, offsetSeconds: Double = 0.0) {
        if (audioNotKept || index !in spans.indices || isFetching) return
        val span = spans[index]
        val spanLength = maxOf(0.0, span.end - span.start)
        val clampedOffset = offsetSeconds.coerceIn(0.0, spanLength)
        val start = span.start + clampedOffset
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
                val file = when (val fetched = clips.fetch(span.jobId)) {
                    is ClipAudio.Result.Ready -> fetched.file
                    ClipAudio.Result.NotKept -> {
                        if (mine == generation && pairingId() == expectedPairing) {
                            audioNotKept = true
                            failed = false
                        }
                        return@launch
                    }
                    ClipAudio.Result.Failed -> {
                        if (mine == generation && pairingId() == expectedPairing) failed = true
                        return@launch
                    }
                }
                if (mine != generation) return@launch
                // Never steal playback if the user switched to something else or re-paired while loading.
                if (pairingId() != expectedPairing) return@launch
                if (playback.playingID != null && playback.playingID != holder) return@launch
                val length = maxOf(0.0, span.end - start)
                val played = playback.playFile(
                    id = playbackID,
                    file = file,
                    startSeconds = start,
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
