package com.ericedouard.life.pendant

import android.content.SharedPreferences
import androidx.core.content.edit
import kotlin.math.abs
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** One short press of a pendant's button, just made: what he said before it is asked at once. `id` is the same however
 * often it is told, so the server counts it once. */
@Serializable
data class Press(val id: String, val source: String, val at: Long)

/** The presses the server doesn't have yet, kept over a restart as his recordings are. */
class Presses(private val prefs: SharedPreferences) {
    var waiting: List<Press> = prefs.getString(KEY, null)?.let { runCatching { Json.decodeFromString<List<Press>>(it) }.getOrNull() }.orEmpty()
        @Synchronized get
        private set(value) {
            field = value
            prefs.edit(commit = true) { putString(KEY, Json.encodeToString(value)) }
        }

    @Synchronized fun add(press: Press) {
        waiting = waiting + press
        lastAt = press.at
    }

    /** The server has it, or will never take it. */
    @Synchronized fun remove(press: Press) {
        waiting = waiting - press
    }

    @Volatile private var lastAt = 0L

    /** He is waiting for what he just asked: what follows goes first. */
    fun isJustNow(now: Long) = abs(now - lastAt) <= HURRY_MILLIS

    private companion object {
        const val KEY = "pendantPresses"
        const val HURRY_MILLIS = 15_000L
    }
}

/** Which of a Limitless Pendant's button reports is a press just made, as the iPhone's `PressGate`: it says its last one again
 * as it connects, and may say one twice. */
class PressGate {
    /** Its count of presses, as last said on this link; null before. */
    private var counted: Long? = null

    /** By its own clock, the last one taken. */
    private var lastAt: Long? = null

    fun linked() {
        counted = null
    }

    fun accept(button: LimitlessMessage.Button, source: String, now: Long): Press? {
        val before = counted
        counted = button.presses
        if (!button.isShort || button.presses == before) return null
        val at = button.at?.takeIf { it > EARLIEST_PLAUSIBLE }
        // Counted on this link, it is new whatever its clock says. Else only its time tells.
        val isNext = before != null && button.presses > before
        if (!isNext && (at == null || abs(at - now) > LIVE_MILLIS || lastAt?.let { abs(at - it) <= SAME_MILLIS } == true)) return null
        if (at != null) lastAt = at
        // Its pages carry the same clock, so the press falls where its sound does.
        return Press("$source-${at ?: now}", source, at?.coerceIn(now - LIVE_MILLIS, now + AHEAD_MILLIS) ?: now)
    }

    private companion object {
        /** 1 January 2020: a clock never set says less. */
        const val EARLIEST_PLAUSIBLE = 1_577_836_800_000L
        const val LIVE_MILLIS = 10_000L
        const val AHEAD_MILLIS = 2_000L
        const val SAME_MILLIS = 500L
    }
}
