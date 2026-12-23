package com.ericedouard.life.dictation

import android.content.SharedPreferences
import java.time.Instant
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** While he dictated: the pendant heard him too, and his computer leaves its copy out. `told`: the computer that knows
 * (`DictationPairing.voiceOf`), null for none. `isOpen`: the microphone was still on when this was written, so its end is the latest it can be. */
@Serializable data class QuietRange(
    val id: String, val startedAt: String, val endedAt: String, val told: String? = null, val isOpen: Boolean = false,
)

/**
 * When he dictated, for the computer that gets the pendant's pages, whichever it is. One is on disk, as long as a dictation may
 * last, before the microphone opens, then cut to what was recorded: a crash leaves out more of the pendant's copy, never less. While one is open, or the computer paired now wasn't told
 * of it, the pendant's pages wait behind it (`UploadWorker`), so none transcribes what he dictated before it is told. One stays after
 * that: the pendant may still hold its copy as he pairs with another computer.
 */
class QuietRanges(private val prefs: SharedPreferences) {
    @Volatile private var ranges: List<QuietRange> =
        prefs.getString(NAME, null)?.let { runCatching { Json.decodeFromString<List<QuietRange>>(it) }.getOrNull() }.orEmpty()

    init {
        // The app ended while he dictated: no microphone is on any more.
        if (isDictating) {
            ranges = ranges.map { it.copy(isOpen = false) }
            write(ranges)
        }
    }

    val isDictating get() = ranges.any { it.isOpen }

    /** Those the computer `voice` was not told of, oldest first. */
    fun waiting(voice: String) = ranges.filter { !it.isOpen && it.told != voice }

    /** Whether the pendant's pages for `voice` wait. */
    fun isHeld(voice: String) = ranges.any { it.isOpen || it.told != voice }

    /** Before the microphone opens at `at` (ms). Throws when it can't be kept: then it doesn't open. */
    fun open(at: Long): String {
        val range = QuietRange(UUID.randomUUID().toString(), wire(at - PAD), wire(at + PhoneMicrophone.LONGEST + PAD), isOpen = true)
        synchronized(this) {
            val next = ranges.filterNot { it.told != null && Instant.parse(it.endedAt).toEpochMilli() < at - KEPT_FOR } + range
            check(write(next)) { "The phone could not keep it" }
            ranges = next
        }
        return range.id
    }

    /** The microphone closed `after` ms: by a clock that never goes back, so the end is never before the start. */
    fun close(id: String, at: Long, after: Long) = change(id) {
        it.copy(endedAt = wire(at + after.coerceIn(0, PhoneMicrophone.LONGEST) + PAD), isOpen = false)
    }

    /** The microphone never opened. */
    fun drop(id: String) = change(id) { null }

    /** The computer `voice` leaves it out, or never will. */
    fun told(id: String, voice: String) = change(id) { it.copy(told = voice) }

    /** On a full disk the one before stands there: longer, or sent twice, and his computer keeps one of each. */
    private fun change(id: String, to: (QuietRange) -> QuietRange?) = synchronized(this) {
        ranges = ranges.mapNotNull { if (it.id == id) to(it) else it }
        write(ranges)
        Unit
    }

    private fun write(next: List<QuietRange>) = prefs.edit().putString(NAME, Json.encodeToString(next)).commit()

    private companion object {
        const val NAME = "quietRanges"
        /** The pendant's clock and the phone's differ a little, on both edges. */
        const val PAD = 2_000L
        /** 30 days: how long the pendant's own copy may take to come. One told is cleared after that, as he next dictates. */
        const val KEPT_FOR = 30 * 86_400_000L

        fun wire(millis: Long) = Instant.ofEpochMilli(millis).toString()
    }
}
