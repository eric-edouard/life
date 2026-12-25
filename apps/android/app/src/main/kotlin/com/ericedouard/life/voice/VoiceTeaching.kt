package com.ericedouard.life.voice

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

/** Copy for voice teaching and recognition (ported from `OwnerVoicePicture.swift`). Zero em or en dashes. */
object VoiceRecognitionWords {
    const val LINES =
        "“This morning I took the long way home through the park. The air was cool, the streets were quiet, and the bakery had just opened.”"

    const val WAKE_PHRASE = "“Hey Life”"

    fun saved(status: OwnerVoiceStatus): Pair<String, String> =
        if (status.isConfirmed == true) {
            "Life knows your voice" to "It gets better with each clip you confirm."
        } else {
            "Your sample is saved" to "Life learns from it."
        }

    fun wakeSeedSummary(seeds: WakeSeeds): String {
        val target = seeds.target.coerceAtLeast(1)
        val count = seeds.count.coerceIn(0, target)
        return when {
            seeds.isComplete -> "$target of $target saved"
            count > 0 -> "$count of $target saved"
            else -> "Three times, for future training"
        }
    }
}

/** Recording duration limits matching `apps/voice-server/openapi.json` (8 to 20 s phrase; 3 to 20 s wake seed). */
object VoiceSampleLength {
    const val ENOUGH_MS = 10_000L
    const val MOST_MS = 20_000L
    const val WAKE_SEED_MIN_MS = 3_000L

    fun isEnough(elapsedMs: Long, minMs: Long = ENOUGH_MS): Boolean = elapsedMs >= minMs

    fun line(elapsedMs: Long, minMs: Long = ENOUGH_MS): String {
        val left = ceil((minMs - elapsedMs) / 1000.0).toInt()
        return when {
            left <= 0 -> "Listening. Stop when you like."
            left == 1 -> "Listening, 1 second to go"
            else -> "Listening, $left seconds to go"
        }
    }
}

/** Ray geometry around the voice ring (ported from `VoiceRays` in `OwnerVoicePicture.swift`). */
object VoiceRays {
    const val PLACES = 24
    const val MOST = 72

    fun count(drawn: Double): Double = drawn.coerceIn(PLACES.toDouble(), MOST.toDouble())

    fun samples(index: Int, drawn: Double): Double {
        val left = drawn - index.toDouble()
        if (left <= 0.0) return 0.0
        val laps = floor(left / MOST.toDouble())
        return laps + min(left - laps * MOST.toDouble(), 1.0)
    }

    fun growth(samples: Double): Double = if (samples > 1.0) 1.0 - 0.8.pow(samples - 1.0) else 0.0
}

/** Loudness over time (0..1) captured from the microphone and replayed across the ray ring. */
class SoundTrace {
    private val levels = mutableListOf<Float>()

    fun hear(level: Float, atMs: Long) {
        val wanted = (atMs.coerceAtLeast(0L).toDouble() / EVERY_MS).roundToInt() + 1
        if (wanted <= levels.size) return
        val clamped = level.coerceIn(0f, 1f)
        repeat(wanted - levels.size) { levels += clamped }
    }

    fun level(atMs: Long): Float {
        if (levels.isEmpty() || atMs < 0L) return 0f
        val place = atMs.toDouble() / EVERY_MS
        val index = floor(place).toInt()
        if (index < 0 || index >= levels.size) return 0f
        val next = if (index + 1 < levels.size) levels[index + 1] else levels[index]
        val fraction = (place - index).toFloat()
        return levels[index] + (next - levels[index]) * fraction
    }

    fun level(atMs: Long, turn: Float): Float {
        val distance = min(turn, 1f - turn) * 2f * AROUND_MS
        return level(atMs - distance.toLong())
    }

    fun clear() {
        levels.clear()
    }

    companion object {
        const val EVERY_MS = 60L
        const val AROUND_MS = 900L
    }
}

/** Recording mode for `RecordVoicePage`. */
enum class VoiceSampleMode(val minMs: Long, val maxMs: Long) {
    Phrase(VoiceSampleLength.ENOUGH_MS, VoiceSampleLength.MOST_MS),
    WakeSeed(VoiceSampleLength.WAKE_SEED_MIN_MS, VoiceSampleLength.MOST_MS),
}

/**
 * Pure pairing-isolated state machine for recording, reviewing, and saving a voice sample (rows C61, C63, C65, C69).
 * Nothing is ever uploaded without explicit `beginSave(activeVoicePairingId)` from `Phase.Review`.
 */
class VoiceSampleSession(
    val mode: VoiceSampleMode = VoiceSampleMode.Phrase,
    initialVoicePairingId: String? = null,
) {
    sealed interface Phase {
        data object Idle : Phase
        data object Opening : Phase
        data class Listening(val startedAtMs: Long) : Phase
        data object Closing : Phase
        class Review(val sound: ByteArray) : Phase
        class Saving(val sound: ByteArray) : Phase
        data object Refused : Phase
        data object Unclear : Phase
        data class Kept(val status: OwnerVoiceStatus) : Phase
        data class WakeSeedSaved(val seeds: WakeSeeds) : Phase
    }

    var originVoicePairingId: String? = initialVoicePairingId
        private set
    var runId: Int = 0
        private set
    var phase: Phase = Phase.Idle
        private set
    var note: String? = null
        private set

    val isRecording: Boolean
        get() = phase is Phase.Opening || phase is Phase.Listening || phase is Phase.Closing

    fun canSave(activeVoicePairingId: String?): Boolean {
        val sound = (phase as? Phase.Review)?.sound ?: return false
        return sound.size in 1..OwnerVoiceAPI.MOST_BYTES &&
            originVoicePairingId != null &&
            originVoicePairingId == activeVoicePairingId
    }

    /** Begins opening the microphone for `activeVoicePairingId`. Returns null if unpaired. */
    fun beginOpening(activeVoicePairingId: String?): Int? {
        discard()
        if (activeVoicePairingId == null) {
            note = NOT_PAIRED
            return null
        }
        originVoicePairingId = activeVoicePairingId
        phase = Phase.Opening
        return runId
    }

    fun onPermissionDenied(expectedRunId: Int): Boolean {
        if (expectedRunId != runId) return false
        phase = Phase.Refused
        note = null
        return true
    }

    fun onListening(expectedRunId: Int, startedAtMs: Long, activeVoicePairingId: String?): Boolean {
        if (expectedRunId != runId) return false
        if (!matchesPairing(activeVoicePairingId)) {
            onPairingChanged(activeVoicePairingId)
            return false
        }
        phase = Phase.Listening(startedAtMs)
        note = null
        return true
    }

    /** True when the recording reached the minimum duration; false means too short and should be cancelled. */
    fun shouldStopOrCancel(nowMs: Long): Boolean {
        val listening = phase as? Phase.Listening ?: return false
        return VoiceSampleLength.isEnough(nowMs - listening.startedAtMs, mode.minMs)
    }

    fun beginClosing(expectedRunId: Int): Boolean {
        if (expectedRunId != runId || phase !is Phase.Listening) return false
        phase = Phase.Closing
        note = null
        return true
    }

    /** Moves captured Ogg Opus bytes into `Review`, rejecting empty or oversized buffers and mismatched pairings. */
    fun onRecorded(expectedRunId: Int, sound: ByteArray?, activeVoicePairingId: String?): Boolean {
        if (expectedRunId != runId) return false
        if (!matchesPairing(activeVoicePairingId)) {
            onPairingChanged(activeVoicePairingId)
            return false
        }
        if (sound == null || sound.isEmpty() || sound.size > OwnerVoiceAPI.MOST_BYTES) {
            interrupted(expectedRunId, if (sound != null && sound.size > OwnerVoiceAPI.MOST_BYTES) TOO_LARGE else STOPPED)
            return false
        }
        phase = Phase.Review(sound)
        note = null
        return true
    }

    /** Transitions from `Review` to `Saving` only when explicitly confirmed and the pairing still matches. */
    fun beginSave(activeVoicePairingId: String?): Pair<Int, ByteArray>? {
        if (!canSave(activeVoicePairingId)) return null
        val sound = (phase as Phase.Review).sound
        val current = ++runId
        phase = Phase.Saving(sound)
        note = null
        return current to sound
    }

    fun onPhraseSaved(expectedRunId: Int, status: OwnerVoiceStatus, activeVoicePairingId: String?): Boolean {
        if (expectedRunId != runId) return false
        if (!matchesPairing(activeVoicePairingId)) {
            onPairingChanged(activeVoicePairingId)
            return false
        }
        val sound = (phase as? Phase.Saving)?.sound ?: return false
        when (status.state) {
            OwnerVoiceStatus.State.Ready -> {
                phase = Phase.Kept(status)
                note = null
            }
            OwnerVoiceStatus.State.Busy, OwnerVoiceStatus.State.Unavailable -> {
                phase = Phase.Review(sound)
                note = status.unknownLine
            }
            OwnerVoiceStatus.State.Needed, OwnerVoiceStatus.State.Retry -> {
                phase = Phase.Unclear
                note = null
            }
            OwnerVoiceStatus.State.Unknown -> {
                phase = Phase.Idle
                note = status.unknownLine
            }
        }
        return true
    }

    fun onWakeSeedSaved(expectedRunId: Int, seeds: WakeSeeds, activeVoicePairingId: String?): Boolean {
        if (expectedRunId != runId) return false
        if (!matchesPairing(activeVoicePairingId)) {
            onPairingChanged(activeVoicePairingId)
            return false
        }
        val sound = (phase as? Phase.Saving)?.sound ?: return false
        when (seeds.state) {
            WakeSeeds.State.Ready, WakeSeeds.State.Needed -> {
                phase = Phase.WakeSeedSaved(seeds)
                note = null
            }
            WakeSeeds.State.Retry -> {
                phase = Phase.Unclear
                note = null
            }
            WakeSeeds.State.Unavailable, WakeSeeds.State.Unknown -> {
                phase = Phase.Review(sound)
                note = WAKE_SEED_UNAVAILABLE
            }
        }
        return true
    }

    /** Keeps the recorded bytes in `Review` so the owner can retry without re-recording. */
    fun onSaveFailed(expectedRunId: Int, activeVoicePairingId: String?): Boolean {
        if (expectedRunId != runId) return false
        if (!matchesPairing(activeVoicePairingId)) {
            onPairingChanged(activeVoicePairingId)
            return false
        }
        val sound = (phase as? Phase.Saving)?.sound ?: return false
        phase = Phase.Review(sound)
        note = SAVE_FAILED
        return true
    }

    fun onCouldNotPlay() {
        note = PLAY_FAILED
    }

    fun interrupted(expectedRunId: Int? = null, message: String = STOPPED): Boolean {
        if (expectedRunId != null && expectedRunId != runId) return false
        discard()
        note = message
        return true
    }

    /** Clears in-memory audio bytes and bumps `runId` so late callbacks are ignored. */
    fun discard() {
        runId++
        phase = Phase.Idle
        note = null
    }

    /** Clears any buffered recording and origin pairing when the active voice pairing changes or disconnects. */
    fun onPairingChanged(activeVoicePairingId: String?) {
        if (activeVoicePairingId != originVoicePairingId) {
            discard()
            originVoicePairingId = null
        }
    }

    private fun matchesPairing(activeVoicePairingId: String?): Boolean =
        originVoicePairingId != null && originVoicePairingId == activeVoicePairingId

    companion object {
        const val STOPPED = "Recording stopped unexpectedly. Find a quiet spot and try again."
        const val SAVE_FAILED = "Your computer didn’t confirm it. Your recording is still here."
        const val PLAY_FAILED = "Couldn’t play it. Try recording again."
        const val NOT_PAIRED = "Pair with your computer first."
        const val TOO_LARGE = "That recording was too large. Try again."
        const val WAKE_SEED_UNAVAILABLE = "Your computer can’t save “Hey Life” clips right now."
    }
}
