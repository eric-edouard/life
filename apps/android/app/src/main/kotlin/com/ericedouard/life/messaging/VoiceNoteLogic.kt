package com.ericedouard.life.messaging

import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.VoiceNoteWords
import com.ericedouard.life.connector.readVoiceNoteTranscript
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.floor

/**
 * Timed-word alignment helpers matching `apps/ios/LifeWire/Sources/Wire/TimedWords.swift`.
 * Each word triple is `[startMs, endMs, utf16Length]` where `utf16Length` includes leading whitespace.
 */
object TimedWords {
    /** Maps each word triple to its non-whitespace UTF-16 `IntRange` in `text`, or `null` if malformed/mismatched. */
    fun ranges(words: List<List<Long>>, text: String): List<IntRange>? {
        if (words.isEmpty()) return null
        var from = 0
        val out = ArrayList<IntRange>(words.size)
        for (word in words) {
            if (word.size != 3 || word[2] < 0L) return null
            val length = word[2].toInt()
            if (from + length > text.length) return null
            var spacing = 0
            while (spacing < length && text[from + spacing].isWhitespace()) spacing++
            val start = from + spacing
            val end = from + length
            out += start until end
            from = end
        }
        return if (from == text.length) out else null
    }

    /** Index of the last word whose `startMs <= millis`, or `null` before the first word begins. */
    fun spokenIndex(words: List<List<Long>>, millis: Long): Int? {
        val index = words.indexOfLast { (it.firstOrNull() ?: Long.MAX_VALUE) <= millis }
        return index.takeIf { it >= 0 }
    }

    /** Start time in seconds for word `index`, clamped to `>= 0.0`, or `null` when out of bounds. */
    fun seekSeconds(words: List<List<Long>>, index: Int): Double? {
        val startMs = words.getOrNull(index)?.firstOrNull() ?: return null
        return maxOf(startMs, 0L) / 1000.0
    }
}

/** Pure display rules matching `VoiceNoteBubble.swift`. */
object VoiceNoteState {
    /** True while the transcript is still on its way (`pending`, `unknown`, `null`); all other states are final. */
    fun isComing(state: ChatMessage.Voice.State?): Boolean = when (state) {
        ChatMessage.Voice.State.NO_SPEECH,
        ChatMessage.Voice.State.FAILED,
        ChatMessage.Voice.State.UNAVAILABLE,
        ChatMessage.Voice.State.NOT_TRANSCRIBED,
        ChatMessage.Voice.State.READY,
        -> false
        ChatMessage.Voice.State.PENDING,
        ChatMessage.Voice.State.UNKNOWN,
        null,
        -> true
    }

    /** Placeholder label when a voice note has no transcript text yet (or never will). */
    fun waitingLabel(state: ChatMessage.Voice.State?): String = when {
        isComing(state) -> "Transcribing…"
        state == ChatMessage.Voice.State.NO_SPEECH -> "Nothing said"
        else -> "No transcript"
    }

    /**
     * Duration for this voice note only: prefers the message's own `durationMs`; falls back to the shared player's
     * duration ONLY when this bubble is the active recording so idle notes never borrow another recording's length.
     */
    fun measuredDurationMs(durationMs: Long, isCurrent: Boolean, playerDurationSeconds: Double?): Long =
        when {
            durationMs > 0L -> durationMs
            isCurrent -> ((playerDurationSeconds ?: 0.0) * 1000.0).toLong().coerceAtLeast(0L)
            else -> 0L
        }

    /** Clock line at the voice note's foot: elapsed time while playing, length while idle, else `"Voice message"`. */
    fun clockText(isCurrent: Boolean, heardSeconds: Double, durationMs: Long): String {
        val lengthSeconds = durationMs / 1000.0
        if (!isCurrent && lengthSeconds <= 0.0) return "Voice message"
        val shown = if (isCurrent) maxOf(heardSeconds, 0.0) else lengthSeconds
        val totalSeconds = floor(shown).toLong().coerceAtLeast(0L)
        val minutes = totalSeconds / 60L
        val seconds = totalSeconds % 60L
        return "$minutes:${seconds.toString().padStart(2, '0')}"
    }
}

/**
 * In-memory cache of voice note word timings (`read_voice_note_transcript`), scoped to one pairing.
 * Never persists transcripts to disk; drops everything when pairing changes or on `forget()`.
 */
class VoiceNoteTranscriptCache(
    private val api: () -> LifeAPI?,
    private val fetch: suspend (LifeAPI, String) -> VoiceNoteWords = { a, id -> a.readVoiceNoteTranscript(id) },
) {
    private var pairingId: String? = null
    private val cached = mutableMapOf<String, List<List<Long>>>()

    private fun current(): LifeAPI? {
        val now = api()
        if (now?.pairingId != pairingId) {
            cached.clear()
            pairingId = now?.pairingId
        }
        return now
    }

    suspend fun words(messageId: String): List<List<Long>>? {
        val active = current() ?: return null
        cached[messageId]?.let { return it }
        val loaded = try {
            fetch(active, messageId).words
        } catch (_: LifeError) {
            return null
        }
        if (current()?.pairingId != active.pairingId) return null
        cached[messageId] = loaded
        return loaded
    }

    fun forget() {
        cached.clear()
        pairingId = null
    }
}

/**
 * Coordinates voice-note fetch ownership before audio downloads finish so tapping note B while note A is downloading
 * immediately supersedes A and prevents A from interrupting B if B finishes first.
 */
class VoiceNotePlayCoordinator {
    private val generation = AtomicLong(0L)

    fun claim(stopActive: () -> Unit): Long {
        val next = generation.incrementAndGet()
        stopActive()
        return next
    }

    fun isOwner(attempt: Long): Boolean = generation.get() == attempt

    companion object {
        val shared = VoiceNotePlayCoordinator()
    }
}
