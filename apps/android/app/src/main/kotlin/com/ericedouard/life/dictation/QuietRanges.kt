package com.ericedouard.life.dictation

import android.content.SharedPreferences
import java.time.Instant
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** While he dictated: the pendant heard him too, and his computer leaves its copy out. `voice`: the computer it is for; null,
 * the first one paired. `isOpen`: the microphone was still on when this was written, so its end is the latest it can be. */
@Serializable data class QuietRange(
    val id: String, val startedAt: String, val endedAt: String, val voice: String? = null, val isOpen: Boolean = false,
)

/**
 * Those still to be sent. One is on disk, as long as a dictation may last, before the microphone opens, then cut to what was
 * recorded: a crash leaves out more of the pendant's copy, never less. While one is open or waits, the pendant's pages wait
 * behind it (`UploadWorker`), so his computer never transcribes what he dictated before it is told.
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

    /** Those for the computer `voice`, oldest first. */
    fun waiting(voice: String) = ranges.filter { !it.isOpen && (it.voice == null || it.voice == voice) }

    /** Before the microphone opens at `at` (ms). Throws when it can't be kept: then it doesn't open. */
    fun open(at: Long, voice: String?): String {
        val range = QuietRange(UUID.randomUUID().toString(), wire(at - PAD), wire(at + PhoneMicrophone.LONGEST + PAD), voice, isOpen = true)
        synchronized(this) {
            check(write(ranges + range)) { "The phone could not keep it" }
            ranges = ranges + range
        }
        return range.id
    }

    /** The microphone closed `after` ms: by a clock that never goes back, so the end is never before the start. */
    fun close(id: String, at: Long, after: Long) = change(id) {
        it.copy(endedAt = wire(at + after.coerceIn(0, PhoneMicrophone.LONGEST) + PAD), isOpen = false)
    }

    /** The microphone never opened, or his computer has it. */
    fun drop(id: String) = change(id) { null }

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

        fun wire(millis: Long) = Instant.ofEpochMilli(millis).toString()
    }
}
