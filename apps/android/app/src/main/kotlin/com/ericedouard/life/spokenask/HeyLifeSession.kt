package com.ericedouard.life.spokenask

import java.security.MessageDigest
import kotlin.math.abs
import kotlinx.serialization.Serializable

/** Voice verification policy (`voice.heyLifeCheck`): defaults to `WAKE` per `#5496`. */
enum class HeyLifeCheckMode(val wire: String) {
    WAKE("wake"),
    EVERYTHING("everything");

    companion object {
        fun of(raw: String?): HeyLifeCheckMode =
            if (raw?.trim()?.lowercase() == EVERYTHING.wire) EVERYTHING else WAKE
    }
}

/** Verified spoken-ask response from `POST /dictation/hey-life/verified`. */
@Serializable
data class HeyLifeVerified(
    val text: String? = null,
    val why: String? = null,
    val isPartlyUnconfirmed: Boolean? = null,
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
    val byTap: Boolean = false,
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
    SpokenCancelled(true),
}

enum class HeyLifeWait(val title: String, val compact: String) {
    Recording("Waiting for the recording…", "Waiting"),

    /** Nothing is waited for any more: his words stay, ready for his tap on Send (`SpokenAskState.waitLine` says why). */
    NeedsSend("Couldn’t confirm this automatically.", "Send it");

    companion object {
        /** Why words still wait for the recording, from the code the voice check gave (`recordingWaitLine` on iOS). */
        fun recordingLine(why: String?): String = when {
            why == "not_his" || why == "unsure_voice" -> "Couldn’t confirm your voice."
            why == "short_greeting" -> "Request was too short to confirm."
            why == "timeout" || why == "request_failed" -> "Your computer didn’t answer in time."
            why == "language" -> "Waiting for full transcription took too long."
            why == "no_speech" || why == "no_clean_sample" || why == "words_outside_turns" -> "Couldn’t hear that clearly enough."
            why?.startsWith("packet_gap_") == true -> "Some audio was dropped."
            else -> "Your recording hasn’t arrived yet."
        }
    }
}

/** Snapshot of one Hey Life ask across wake, listening, transcribing, answering, answered, ended, or stopped. */
data class SpokenAskState(
    val id: String,
    val wakeStartMs: Long,
    val wakeEndMs: Long,
    val joinsUntilMs: Long,
    val phase: Phase = Phase.Listening,
    val words: String? = null,
    val sent: String? = null,
    val sentAtMs: Long? = null,
    val sendHeld: String? = null,
    val isContinuation: Boolean = false,
    val acceptsContinuation: Boolean = true,
    val isPartlyUnconfirmed: Boolean = false,
    val isClosed: Boolean = false,
    val waitingOn: HeyLifeWait? = null,
    /** Why his words wait for his tap, in his words, while `waitingOn` is `NeedsSend`. */
    val waitLine: String? = null,
    /** Life's entry that ended this wake without running it: what he then sends by his tap is never ended by it. */
    val refusedEntry: Int? = null,
    val firstWakeEndMs: Long = wakeEndMs,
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
    val showsBanner: Boolean
        get() = when (val p = phase) {
            is Phase.Answered -> false
            is Phase.Ended -> p.reason == HeyLifeEnd.TranscriptionOff || p.reason == HeyLifeEnd.NoNews || p.reason == HeyLifeEnd.SpokenCancelled
            Phase.Listening, Phase.Transcribing, is Phase.Answering, is Phase.EntryEnded -> true
        }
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
 * - Tracks speech end (`500 ms` spoken + `1200 ms` quiet measured at frame end; ignores pre-roll).
 * - Guards every mutation by `askId` and non-final phase so late callbacks never clobber a newer wake.
 * - Leaves `verified.text == null` in `Transcribing` so the pendant batch upload delivers the answer or `#5494` refusal.
 * - Trusts the voice server authoritatively for `voice.heyLifeCheck` (`#5496`).
 * - Allows `#5380` stop requests only on accepted/sent turns (`Answering` or `sent != null`).
 * - Clears unsent asks on `cancel()` (`state = null`) and wipes all state on pairing change or unpair.
 */
class HeyLifeSession(
    var checkMode: HeyLifeCheckMode = HeyLifeCheckMode.WAKE,
) {
    var originPairingId: String? = null
        private set
    var state: SpokenAskState? = null
        private set

    /** The asks he stopped that Life has not ended yet. */
    private val stopping = mutableSetOf<String>()
    private val joinedWakeStartsMs = mutableListOf<Long>()
    private var activeJoinGapMs = SpokenAskState.DEFAULT_JOIN_GAP_MS
    private var spokenMs = 0L
    internal var lastVoiceMs: Long? = null
        private set

    /** Every wake start belonging to the current ask (oldest first), so cancel covers all joined wakes. */
    fun activeWakeStartsMs(): List<Long> {
        val current = state ?: return emptyList()
        return if (joinedWakeStartsMs.isEmpty()) listOf(current.wakeStartMs) else joinedWakeStartsMs.toList()
    }

    fun isStopping(askId: String): Boolean = askId in stopping

    /** True once at least `MIN_SPOKEN_MS` of speech has been heard on the active wake. */
    val canEndOnSilence: Boolean get() = spokenMs >= SpokenAskState.MIN_SPOKEN_MS

    /** Starts or deduplicates a wake for `pairingId`. Returns the active ask state, or null when unpaired. */
    fun onWake(
        pairingId: String?,
        wakeStartMs: Long,
        wakeEndMs: Long,
        joinGapMs: Long = SpokenAskState.DEFAULT_JOIN_GAP_MS,
    ): SpokenAskState? {
        if (pairingId == null) {
            onPairingChanged(null)
            return null
        }
        if (originPairingId != pairingId) onPairingChanged(pairingId)
        val current = state
        if (current != null && abs(current.wakeStartMs - wakeStartMs) <= SpokenAskState.SAME_WAKE_WITHIN_MS) {
            return current
        }
        if (current != null && current.sent == null && current.isBeforeEntry && !current.isClosed && current.refusedEntry == null && wakeStartMs <= current.joinsUntilMs) {
            if (joinedWakeStartsMs.none { abs(it - wakeStartMs) <= SpokenAskState.SAME_WAKE_WITHIN_MS }) {
                joinedWakeStartsMs += wakeStartMs
            }
            val cap = current.wakeStartMs + SpokenAskState.LONGEST_LISTENING_MS
            val next = current.copy(
                wakeEndMs = maxOf(current.wakeEndMs, wakeEndMs),
                joinsUntilMs = maxOf(current.joinsUntilMs, (wakeEndMs + activeJoinGapMs).coerceAtMost(cap)),
                phase = SpokenAskState.Phase.Listening,
                waitingOn = null,
                waitLine = null,
            )
            state = next
            return next
        }
        originPairingId = pairingId
        activeJoinGapMs = joinGapMs.coerceAtLeast(0L)
        spokenMs = 0L
        lastVoiceMs = null
        joinedWakeStartsMs.clear()
        joinedWakeStartsMs += wakeStartMs
        val cap = wakeStartMs + SpokenAskState.LONGEST_LISTENING_MS
        val next = SpokenAskState(
            id = SpokenAskState.idOf(wakeStartMs),
            wakeStartMs = wakeStartMs,
            wakeEndMs = wakeEndMs,
            joinsUntilMs = (wakeEndMs + activeJoinGapMs).coerceAtMost(cap),
        )
        state = next
        return next
    }

    /** Feeds one voice-detected frame while listening. Returns true when quiet or the 120 s cap moves to `Transcribing`. */
    fun onSpeechFrame(nowMs: Long, isVoice: Boolean, frameMs: Long): Boolean {
        val current = state ?: return false
        if (current.phase != SpokenAskState.Phase.Listening) return false
        val cap = current.wakeStartMs + SpokenAskState.LONGEST_LISTENING_MS
        if (nowMs >= cap) {
            state = current.copy(phase = SpokenAskState.Phase.Transcribing, acceptsContinuation = false)
            return true
        }
        if (nowMs < current.wakeStartMs) return false
        val frameEndMs = nowMs + frameMs.coerceAtLeast(0L)
        if (isVoice) {
            val voiceEnd = maxOf(lastVoiceMs ?: Long.MIN_VALUE, frameEndMs)
            spokenMs += frameMs.coerceAtLeast(0L)
            lastVoiceMs = voiceEnd
            val nextJoinsUntil = maxOf(current.joinsUntilMs, (voiceEnd + activeJoinGapMs).coerceAtMost(cap))
            if (nextJoinsUntil != current.joinsUntilMs) {
                state = current.copy(joinsUntilMs = nextJoinsUntil)
            }
            return false
        }
        val last = lastVoiceMs ?: return false
        if (spokenMs >= SpokenAskState.MIN_SPOKEN_MS && frameEndMs - last >= SpokenAskState.QUIET_END_MS) {
            state = current.copy(phase = SpokenAskState.Phase.Transcribing)
            return true
        }
        return false
    }

    /** Moves an active listening ask to `Transcribing` (used by the silence clock, 120 s cap, or two-preview close). */
    fun finishListening(
        askId: String,
        pairingId: String?,
        closed: Boolean = false,
        requireMinSpoken: Boolean = false,
    ): Boolean {
        if (!matchesPairing(pairingId)) return false
        val current = activeAsk(askId) ?: return false
        if (current.phase != SpokenAskState.Phase.Listening) return false
        if (!closed && requireMinSpoken && !canEndOnSilence) return false
        state = current.copy(
            phase = SpokenAskState.Phase.Transcribing,
            acceptsContinuation = if (closed) false else current.acceptsContinuation,
            isClosed = current.isClosed || closed,
        )
        return true
    }

    /** Returns an unclosed, unsent `Transcribing` ask back to `Listening` when speech resumes before verification lands. */
    fun resumeListening(askId: String, nowMs: Long, frameMs: Long, pairingId: String?): Boolean {
        if (!matchesPairing(pairingId)) return false
        val current = activeAsk(askId) ?: return false
        if (current.phase != SpokenAskState.Phase.Transcribing || current.sent != null || current.isClosed) return false
        if (current.waitingOn == HeyLifeWait.NeedsSend) return false
        val cap = current.wakeStartMs + SpokenAskState.LONGEST_LISTENING_MS
        if (nowMs >= cap) return false
        val frameEnd = nowMs + frameMs.coerceAtLeast(0L)
        spokenMs += frameMs.coerceAtLeast(0L)
        lastVoiceMs = maxOf(lastVoiceMs ?: Long.MIN_VALUE, frameEnd)
        state = current.copy(
            phase = SpokenAskState.Phase.Listening,
            waitingOn = null,
            joinsUntilMs = maxOf(current.joinsUntilMs, (frameEnd + activeJoinGapMs).coerceAtMost(cap)),
        )
        return true
    }

    /** Silently clears an ask that starts nothing (held, or no "Hey Life" in it) without emitting a failure cue. */
    fun dismiss(askId: String, pairingId: String?): Boolean {
        if (!matchesPairing(pairingId)) return false
        val current = activeAsk(askId) ?: return false
        if (current.sent != null || !current.isBeforeEntry) return false
        state = null
        stopping.remove(askId)
        spokenMs = 0L
        lastVoiceMs = null
        return true
    }

    fun onWords(askId: String, text: String, isContinuation: Boolean = false) {
        val current = activeAsk(askId) ?: return
        if (!current.isBeforeEntry || current.sent != null) return
        state = current.copy(words = text.trim().ifEmpty { null }, isContinuation = isContinuation)
    }

    /**
     * Applies the voice server's verdict for `askId`. Trusts the server's `voice.heyLifeCheck` decision; when
     * `verified.text` is null/blank, skips auto-send and leaves the ask in `Transcribing` so the batch upload
     * delivers the answer or authoritative `#5494` refusal.
     */
    fun onVerdict(askId: String, verified: HeyLifeVerified, pairingId: String?, sentAtMs: Long? = null): String? {
        if (!matchesPairing(pairingId)) return null
        val current = activeAsk(askId) ?: return null
        if (current.sent != null) return null
        val clean = verified.text?.trim()?.ifEmpty { null }
        if (clean == null) {
            if (!current.isBeforeEntry || current.waitingOn == HeyLifeWait.NeedsSend) return null
            state = current.copy(
                phase = SpokenAskState.Phase.Transcribing,
                waitingOn = HeyLifeWait.Recording,
            )
            return null
        }
        state = current.copy(
            sent = clean,
            sentAtMs = sentAtMs,
            waitingOn = null,
            waitLine = null,
            sendHeld = null,
            isPartlyUnconfirmed = verified.isPartlyUnconfirmed == true,
        )
        return clean
    }

    /** The recording took too long: words he can send wait for his tap, `line` saying why. False when he has none. */
    fun onRecordingTimedOut(askId: String, line: String, pairingId: String?): Boolean {
        if (!matchesPairing(pairingId)) return false
        val current = activeAsk(askId) ?: return false
        if (current.phase != SpokenAskState.Phase.Transcribing || !current.canSend) return false
        state = current.copy(waitingOn = HeyLifeWait.NeedsSend, waitLine = line)
        return true
    }

    /** His tap sends the words he sees, heard up to `sentAtMs`. Returns them, or null when there is nothing to send. */
    fun onPreviewSent(askId: String, pairingId: String?, sentAtMs: Long): String? {
        if (!matchesPairing(pairingId)) return null
        val current = activeAsk(askId)?.takeIf { it.canSend } ?: return null
        val words = current.words ?: return null
        state = current.copy(
            phase = SpokenAskState.Phase.Transcribing,
            sent = words,
            sentAtMs = sentAtMs,
            waitingOn = null,
            waitLine = null,
            sendHeld = null,
        )
        return words
    }

    /** What his tap sent did not go: his words are back, ready for another tap. */
    fun onPreviewHeld(askId: String, line: String, pairingId: String?) {
        if (!matchesPairing(pairingId)) return
        val current = activeAsk(askId) ?: return
        if (!current.isBeforeEntry || current.sent == null) return
        stopping.remove(current.id)
        state = current.copy(sent = null, sentAtMs = null, waitingOn = HeyLifeWait.NeedsSend, waitLine = line)
    }

    fun onSendHeld(askId: String, reason: String, pairingId: String?) {
        if (!matchesPairing(pairingId)) return
        val current = activeAsk(askId) ?: return
        state = current.copy(sendHeld = reason)
    }

    fun onAnswering(askId: String, entry: Int, step: String? = null, pairingId: String?) {
        if (!matchesPairing(pairingId)) return
        val current = activeAsk(askId) ?: return
        state = current.copy(phase = SpokenAskState.Phase.Answering(entry, step), waitingOn = null, waitLine = null)
    }

    fun onAnswered(askId: String, entry: Int, firstLine: String? = null, pairingId: String?) {
        if (!matchesPairing(pairingId)) return
        val current = activeAsk(askId) ?: return
        stopping.remove(current.id)
        state = current.copy(phase = SpokenAskState.Phase.Answered(entry, firstLine), waitingOn = null, waitLine = null)
    }

    fun onEntryEnded(askId: String, entry: Int, line: String, canContinue: Boolean = false, pairingId: String?) {
        if (!matchesPairing(pairingId)) return
        val current = state?.takeIf {
            it.id == askId && (!it.isFinal || (it.phase as? SpokenAskState.Phase.Ended)?.reason == HeyLifeEnd.SpokenCancelled)
        } ?: return
        stopping.remove(current.id)
        // Life never ran it, and his words are on screen: they stay, ready for his tap. One it ran shows in its own row.
        state = if (current.canSend && !canContinue) {
            current.copy(
                phase = SpokenAskState.Phase.Transcribing,
                waitingOn = HeyLifeWait.NeedsSend,
                waitLine = line,
                refusedEntry = entry,
                acceptsContinuation = false,
            )
        } else {
            current.copy(
                phase = SpokenAskState.Phase.EntryEnded(entry, line, canContinue),
                waitingOn = null,
                waitLine = null,
                acceptsContinuation = false,
            )
        }
    }

    /** Ends an active unsent wake calmly as `SpokenCancelled` after two live readings agree. */
    fun onSpokenCancelled(askId: String, pairingId: String?): List<Long> {
        if (!matchesPairing(pairingId)) return emptyList()
        val current = activeAsk(askId) ?: return emptyList()
        if (current.sent != null || !current.isBeforeEntry) return emptyList()
        val wakes = activeWakeStartsMs()
        stopping.remove(current.id)
        state = current.copy(
            phase = SpokenAskState.Phase.Ended(HeyLifeEnd.SpokenCancelled),
            waitingOn = null,
            acceptsContinuation = false,
            isClosed = true,
        )
        return wakes
    }

    fun onEnded(askId: String, reason: HeyLifeEnd, pairingId: String?) {
        if (!matchesPairing(pairingId)) return
        val current = activeAsk(askId) ?: return
        stopping.remove(current.id)
        state = current.copy(phase = SpokenAskState.Phase.Ended(reason), acceptsContinuation = false)
    }

    /** Begins stopping an accepted/sent Hey Life ask (`#5380`). Rejects unsent `Listening`/`Transcribing` asks. */
    fun beginStop(askId: String, pairingId: String?): Boolean {
        if (!matchesPairing(pairingId)) return false
        val current = activeAsk(askId) ?: return false
        val isAccepted = current.phase is SpokenAskState.Phase.Answering || current.sent != null
        return isAccepted && stopping.add(askId)
    }

    /** Life took the Stop. One it had no entry for is gone; one it was answering ends with its entry. */
    fun onStopConfirmed(askId: String, pairingId: String?) {
        if (!matchesPairing(pairingId) || askId !in stopping) return
        val current = activeAsk(askId) ?: return
        if (current.phase is SpokenAskState.Phase.Answering) return
        stopping -= askId
        state = null
        joinedWakeStartsMs.clear()
        spokenMs = 0L
        lastVoiceMs = null
    }

    /** Cancels an unsent wake (`×`) by clearing it (`state = null`, matching `SpokenAsks.swift`). */
    fun cancel(): Boolean {
        val current = state ?: return false
        if (!current.canCancel) return false
        state = null
        stopping.clear()
        joinedWakeStartsMs.clear()
        spokenMs = 0L
        lastVoiceMs = null
        return true
    }

    /** Clears all active state, stop progress, and origin pairing on unpair or re-pair. */
    fun onPairingChanged(activePairingId: String?) {
        if (activePairingId != originPairingId) {
            originPairingId = activePairingId
            state = null
            stopping.clear()
            joinedWakeStartsMs.clear()
            activeJoinGapMs = SpokenAskState.DEFAULT_JOIN_GAP_MS
            spokenMs = 0L
            lastVoiceMs = null
        }
    }

    private fun activeAsk(askId: String): SpokenAskState? =
        state?.takeIf { it.id == askId && !it.isFinal }

    private fun matchesPairing(pairingId: String?): Boolean =
        originPairingId != null && originPairingId == pairingId
}
