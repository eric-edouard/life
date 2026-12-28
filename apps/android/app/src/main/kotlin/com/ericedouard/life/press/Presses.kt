package com.ericedouard.life.press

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
    val waiting: List<Press>
        @Synchronized get() = prefs.getString(KEY, null)?.let { Json.decodeFromString<List<Press>>(it) }.orEmpty()

    private val held: List<AcceptedPress>
        get() = prefs.getString(HELD, null)?.let { Json.decodeFromString<List<AcceptedPress>>(it) }.orEmpty()

    /** One disk transaction before a wake can close or an upload can see a press. */
    @Synchronized fun receive(report: ButtonReport, pairing: String?, wakeStart: Long?, wakeEnd: Long? = null): AcceptedPress? {
        val same = prefs.getString(PAIRING, null) == pairing
        val previous = prefs.getLong(LAST, 0).takeIf { same && it > 0 }
        val accepted = report.accept(previous, wakeStart)?.copy(wakeEnd = wakeEnd) ?: return null
        val edit = prefs.edit().putString(PAIRING, pairing).putLong(LAST, report.at)
        if (!same) edit.remove(HELD)
        if (wakeStart != null) {
            edit.putString(HELD, Json.encodeToString((if (same) held else emptyList()) + accepted))
        } else {
            edit.putString(KEY, Json.encodeToString(waiting + accepted.press))
        }
        if (!edit.commit()) return null
        lastAt = report.at
        return accepted
    }

    @Synchronized fun unmarked(pairing: String): List<AcceptedPress> =
        if (prefs.getString(PAIRING, null) != pairing) emptyList() else held.filter { !it.marked && it.wakeEnd != null }

    @Synchronized fun marked(pairing: String, item: AcceptedPress) {
        if (prefs.getString(PAIRING, null) != pairing) return
        val updated = held.map { if (it == item) it.copy(marked = true) else it }
        prefs.edit(commit = true) { putString(HELD, Json.encodeToString(updated)) }
    }

    /** Move to the ordinary queue only on a definite false wake, with the original id and clock. */
    @Synchronized fun resolve(pairing: String, wakeStart: Long, isFalseWake: Boolean): List<AcceptedPress> {
        if (prefs.getString(PAIRING, null) != pairing) return emptyList()
        val (matched, rest) = held.partition { it.wakeStart == wakeStart }
        if (matched.isEmpty()) return emptyList()
        val edit = prefs.edit().putString(HELD, Json.encodeToString(rest))
        if (isFalseWake) edit.putString(KEY, Json.encodeToString(waiting + matched.map { it.press }))
        return if (edit.commit() && isFalseWake) matched else emptyList()
    }

    @Synchronized fun forgetPairing() {
        prefs.edit(commit = true) { remove(PAIRING); remove(HELD); remove(LAST); remove(KEY) }
        lastAt = 0
    }

    @Synchronized fun add(press: Press) {
        prefs.edit(commit = true) { putString(KEY, Json.encodeToString(waiting + press)) }
        lastAt = press.at
    }

    @Synchronized fun remove(press: Press) {
        prefs.edit(commit = true) { putString(KEY, Json.encodeToString(waiting - press)) }
    }

    @Volatile private var lastAt = 0L

    /** He is waiting for what he just asked: what follows goes first. */
    fun isJustNow(now: Long) = abs(now - lastAt) <= HURRY_MILLIS

    private companion object {
        const val HELD = "pendantWakePresses"
        const val PAIRING = "pendantPressPairing"
        const val LAST = "pendantLastPress"
        const val KEY = "pendantPresses"
        const val HURRY_MILLIS = 15_000L
    }
}
