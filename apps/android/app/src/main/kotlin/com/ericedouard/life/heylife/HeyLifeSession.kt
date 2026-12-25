package com.ericedouard.life.heylife

import java.security.MessageDigest
import kotlin.math.abs

/** Phone-local reasons a Hey Life wake ended without an answer (mirrors `HeyLifeEnd` in `HeyLife.swift`). */
enum class HeyLifeEnd(val isFinal: Boolean) {
    PendantDropped(false),
    LiveLost(false),
    Offline(false),
    MacNotAnswering(false),
    UploadFailed(false),
    TranscriptionOff(true),
    WakeRefused(true),
    NoNews(true),
}

/** Snapshot of one Hey Life ask across wake, listening, transcribing, answering, answered, ended, or stopped. */
data class HeyLifeState(
    val id: String,
    val wakeStartMs: Long,
    val wakeEndMs: Long,
    val joinsUntilMs: Long,
    val phase: Phase = Phase.Listening,
    val words: String? = null,
    val sent: String? = null,
    val sendHeld: String? = null,
    val isContinuation: Boolean = false,
    val acceptsContinuation: Boolean = true,
    val isPartlyUnconfirmed: Boolean = false,
) {
    sealed interface Phase {
        data object Listening : Phase
        data object Transcribing : Phase
        data class Answering(val entry: Int, val step: String? = null) : Phase
        data class Answered(val entry: Int, val firstLine: String? = null) : Phase
        data class EntryEnded(val entry: Int, val line: String, val canContinue: Boolean) : Phase
        data class Ended(val reason: HeyLifeEnd) : Phase
    }

    val isBeforeEntry: Boolean get() = phase is Phase.Listening || phase is Phase.Transcribing
    val canCancel: Boolean get() = sent == null && isBeforeEntry
    val canSend: Boolean get() = sent == null && !isContinuation && !words.isNullOrBlank() && isBeforeEntry
    val isFinal: Boolean
        get() = when (phase) {
            is Phase.Answered, is Phase.EntryEnded -> true
            is Phase.Ended -> phase.reason.isFinal
            Phase.Listening, Phase.Transcribing, is Phase.Answering -> false
        }

    companion object {
        const val SAME_WAKE_WITHIN_MS = 500L
        const val LONGEST_LISTENING_MS = 120_000L
        const val DEFAULT_JOIN_GAP_MS = 15_000L
        const val QUIET_END_MS = 1_200L
        const val MIN_SPOKEN_MS = 500L

        /** Deterministic ask id shared with the server and iOS (`hey-life:<ms>` SHA-256 UUIDv4-masked). */
        fun idOf(wakeStartMs: Long): String {
            val digest = MessageDigest.getInstance("SHA-256")
                .digest("hey-life:$wakeStartMs".toByteArray(Charsets.UTF_8))
                .copyOf(16)
            digest[6] = ((digest[6].toInt() and 0x0F) or 0x40).toByte()
            digest[8] = ((digest[8].toInt() and 0x3F) or 0x80).toByte()
            val hex = digest.joinToString("") { "%02x".format(it) }
            return "${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20, 32)}"
        }
    }
}

/**
 * Pure pairing-isolated state machine for one spoken Hey Life ask (Order V5a):
 * - One wake makes one ask (dedups within `500 ms`, caps listening at `120 s`).
 * - Tracks speech end (`500 ms` spoken + `1200 ms` quiet).
 * - Applies `#5496` default `WAKE` verification (`isPartlyUnconfirmed` keeps words; `EVERYTHING` refuses).
 * - Tracks `#5380` stop requests on accepted asks until settled or server `"You stopped this."`.
 * - Wipes all in-flight state on pairing change or unpair.
 */
class HeyLifeSession(
    var checkMode: HeyLifeCheckMode = HeyLifeCheckMode.WAKE,
) {
    var originPairingId: String? = null
        private set
    var state: HeyLifeState? = null
        private set
    var generation: Int = 0
        private set

    private val stopStates = mutableMapOf<String, HeyLifeStopState>()
    private var spokenMs = 0L
    private var lastVoiceMs: Long? = null

    fun stopState(askId: String): HeyLifeStopState? = stopStates[askId]

    /** Starts or deduplicates a wake for `pairingId`. Returns the active ask state, or null when unpaired. */
    fun onWake(
        pairingId: String?,
        wakeStartMs: Long,
        wakeEndMs: Long,
        joinGapMs: Long = HeyLifeState.DEFAULT_JOIN_GAP_MS,
    ): HeyLifeState? {
        if (pairingId == null) {
            onPairingChanged(null)
            return null
        }
        if (originPairingId != pairingId) onPairingChanged(pairingId)
        val current = state
        if (current != null && abs(current.wakeStartMs - wakeStartMs) <= HeyLifeState.SAME_WAKE_WITHIN_MS) {
            return current
        }
        originPairingId = pairingId
        generation++
        spokenMs = 0L
        lastVoiceMs = null
        val cap = wakeStartMs + HeyLifeState.LONGEST_LISTENING_MS
        val next = HeyLifeState(
            id = HeyLifeState.idOf(wakeStartMs),
            wakeStartMs = wakeStartMs,
            wakeEndMs = wakeEndMs,
            joinsUntilMs = (wakeEndMs + joinGapMs).coerceAtMost(cap),
        )
        state = next
        return next
    }

    /** Feeds one voice-detected frame while listening. Returns true when quiet ends the turn and moves to `Transcribing`. */
    fun onSpeechFrame(nowMs: Long, isVoice: Boolean, frameMs: Long): Boolean {
        val current = state ?: return false
        if (current.phase != HeyLifeState.Phase.Listening) return false
        val cap = current.wakeStartMs + HeyLifeState.LONGEST_LISTENING_MS
        if (nowMs >= cap) {
            state = current.copy(phase = HeyLifeState.Phase.Transcribing, acceptsContinuation = false)
            return true
        }
        if (isVoice) {
            spokenMs += frameMs.coerceAtLeast(0L)
            lastVoiceMs = nowMs + frameMs.coerceAtLeast(0L)
            return false
        }
        val last = lastVoiceMs ?: return false
        if (spokenMs >= HeyLifeState.MIN_SPOKEN_MS && nowMs - last >= HeyLifeState.QUIET_END_MS) {
            state = current.copy(phase = HeyLifeState.Phase.Transcribing)
            return true
        }
        return false
    }

    fun onWords(text: String, isContinuation: Boolean = false) {
        val current = state ?: return
        if (!current.isBeforeEntry || current.sent != null) return
        state = current.copy(words = text.trim().ifEmpty { null }, isContinuation = isContinuation)
    }

    /** Applies the voice server's verdict using `checkMode` (`WAKE` default per `#5496`). Returns accepted words or null. */
    fun onVerdict(verified: HeyLifeVerified, pairingId: String?): String? {
        if (!matchesPairing(pairingId)) return null
        val current = state ?: return null
        val clean = verified.text?.trim()?.ifEmpty { null }
        val partlyUnconfirmed = verified.isPartlyUnconfirmed == true
        val refused = clean == null || (partlyUnconfirmed && (checkMode == HeyLifeCheckMode.EVERYTHING || current.isContinuation))
        if (refused) {
            state = current.copy(phase = HeyLifeState.Phase.Ended(HeyLifeEnd.WakeRefused), acceptsContinuation = false)
            return null
        }
        state = current.copy(sent = clean, sendHeld = null, isPartlyUnconfirmed = partlyUnconfirmed)
        return clean
    }

    fun onSendHeld(reason: String, pairingId: String?) {
        if (!matchesPairing(pairingId)) return
        val current = state ?: return
        state = current.copy(sendHeld = reason)
    }

    fun onAnswering(entry: Int, step: String? = null, pairingId: String?) {
        if (!matchesPairing(pairingId)) return
        val current = state ?: return
        state = current.copy(phase = HeyLifeState.Phase.Answering(entry, step))
    }

    fun onAnswered(entry: Int, firstLine: String? = null, pairingId: String?) {
        if (!matchesPairing(pairingId)) return
        val current = state ?: return
        stopStates.remove(current.id)
        state = current.copy(phase = HeyLifeState.Phase.Answered(entry, firstLine))
    }

    fun onEntryEnded(entry: Int, line: String, canContinue: Boolean = false, pairingId: String?) {
        if (!matchesPairing(pairingId)) return
        val current = state ?: return
        stopStates.remove(current.id)
        state = current.copy(
            phase = HeyLifeState.Phase.EntryEnded(entry, line, canContinue),
            acceptsContinuation = false,
        )
    }

    fun onEnded(reason: HeyLifeEnd, pairingId: String?) {
        if (!matchesPairing(pairingId)) return
        val current = state ?: return
        stopStates.remove(current.id)
        state = current.copy(phase = HeyLifeState.Phase.Ended(reason), acceptsContinuation = false)
    }

    /** Begins stopping an accepted Hey Life ask (`#5380`). Returns false if already stopping or not active. */
    fun beginStop(askId: String, pairingId: String?): Boolean {
        if (!matchesPairing(pairingId)) return false
        val current = state ?: return false
        if (current.id != askId || current.isFinal || stopStates[askId] == HeyLifeStopState.Stopping) return false
        stopStates[askId] = HeyLifeStopState.Stopping
        return true
    }

    /** Applies the server's stop response (`{ done, why }`) for an accepted Hey Life ask (`#5380`). */
    fun onStopReply(askId: String, done: Boolean, why: String?, pairingId: String?) {
        if (!matchesPairing(pairingId)) return
        if (stopStates[askId] != HeyLifeStopState.Stopping) return
        val current = state
        if (current == null || current.id != askId || current.isFinal) {
            stopStates.remove(askId)
            return
        }
        if (!done) {
            stopStates[askId] = HeyLifeStopState.Failed(why ?: "Couldn’t stop right now.")
        }
    }

    /** Cancels an unsent wake (`×`) and refuses follow-ups. */
    fun cancel(): Boolean {
        val current = state ?: return false
        if (!current.canCancel) return false
        generation++
        state = current.copy(phase = HeyLifeState.Phase.Ended(HeyLifeEnd.WakeRefused), acceptsContinuation = false)
        return true
    }

    /** Clears all active state, stop progress, and origin pairing on unpair or re-pair. */
    fun onPairingChanged(activePairingId: String?) {
        if (activePairingId != originPairingId) {
            generation++
            originPairingId = activePairingId
            state = null
            stopStates.clear()
            spokenMs = 0L
            lastVoiceMs = null
        }
    }

    private fun matchesPairing(pairingId: String?): Boolean =
        originPairingId != null && originPairingId == pairingId
}
