package com.ericedouard.life.press

import android.content.SharedPreferences
import com.ericedouard.life.thread.WireEntry
import androidx.core.content.edit
import kotlin.math.abs
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** One short press of a pendant's button, just made: what he said before it is asked at once. `id` is the same however
 * often it is told, so the server counts it once. */
@Serializable
data class Press(val id: String, val source: String, val at: Long)

/** The presses the server doesn't have yet, kept over a restart as his recordings are. */
class Presses(private val prefs: SharedPreferences, private val now: () -> Long = System::currentTimeMillis, private val saveFailed: () -> Unit = {}) {
    @Volatile var generation = 0L
        private set

    val waiting: List<Press>
        @Synchronized get() = prefs.getString(KEY, null)?.let { Json.decodeFromString<List<Press>>(it) }.orEmpty()

    private val held: List<AcceptedPress>
        get() {
            val saved = prefs.getString(HELD, null)?.let { Json.decodeFromString<List<AcceptedPress>>(it) } ?: return emptyList()
            val cutoff = now() - 86_400_000L
            val fresh = saved.filter { (it.wakeStart ?: it.press.at) >= cutoff }
            if (fresh.size != saved.size) save(prefs.edit().putString(HELD, Json.encodeToString(fresh)))
            return fresh
        }

    /** One disk transaction before a wake can close or an upload can see a press. */
    @Synchronized fun receive(report: ButtonReport, pairing: String?, wakeStart: Long?, wakeEnd: Long? = null,
        expectedGeneration: Long = generation): AcceptedPress? {
        if (generation != expectedGeneration || pairing == null) return null
        val same = prefs.getString(PAIRING, null) == pairing
        val key = LAST + report.device
        val previous = if (same) prefs.getString(key, null)?.let { Json.decodeFromString<PressClock>(it) } else null
        val accepted = report.accept(previous, wakeStart)?.copy(wakeEnd = wakeEnd)
        if (accepted == null) {
            // A suppressed repeat becomes the first firmware status on the next link.
            if (previous != null && report.event != null && report.event != previous.event) {
                save(prefs.edit().putString(key, Json.encodeToString(previous.copy(event = report.event))))
            }
            return null
        }
        val edit = prefs.edit().putString(PAIRING, pairing)
        if (!same) {
            edit.remove(HELD).remove(KEY)
            prefs.all.keys.filter { it.startsWith(LAST) }.forEach { edit.remove(it) }
        }
        edit.putString(key, Json.encodeToString(PressClock(report.at, report.elapsedMs, report.event)))
        if (wakeStart != null) {
            edit.putString(HELD, Json.encodeToString((if (same) held else emptyList()) + accepted))
        } else {
            edit.putString(KEY, Json.encodeToString((if (same) waiting else emptyList()) + accepted.press))
        }
        save(edit)
        lastAt = report.at
        return accepted
    }

    // Android updates this process's preferences even on a failed commit. Continue with that same id immediately.
    private fun save(edit: SharedPreferences.Editor) {
        if (!edit.commit()) saveFailed()
    }

    @Synchronized fun unmarked(pairing: String): List<AcceptedPress> =
        if (prefs.getString(PAIRING, null) != pairing) emptyList() else held.filter { !it.marked && it.wakeEnd != null }

    /** A refused registration ends an unresolved hold. Only an explicit noRequest can release it. */
    @Synchronized fun follow(pairing: String, history: List<WireEntry>, refused: AcceptedPress? = null): List<AcceptedPress> {
        if (prefs.getString(PAIRING, null) != pairing) return emptyList()
        val holds = if (refused == null) held else unmarked(pairing).filter { it == refused }
        return holds.mapNotNull { it.wakeStart }.distinct().flatMap { wake ->
            val entries = history.filter { it.wakeStart?.toEpochMilli() == wake }
            val taken = entries.any { !it.words.isNullOrBlank() || (it.markedWakeEnd != null && it.markedWakeEnd != "noRequest") }
            val missed = entries.any { it.markedWakeEnd == "noRequest" }
            if (taken || missed || refused != null) resolve(pairing, wake, missed && !taken) else emptyList()
        }
    }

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
        save(edit)
        return if (isFalseWake) matched else emptyList()
    }

    @Synchronized fun disconnect() {
        generation++
        lastAt = 0
    }

    /** The voice key is server|computer public key|local grant. Only a proved computer can inherit a queue. */
    @Synchronized fun reconnect(pairing: String, newGrant: Boolean = false) {
        val old = prefs.getString(PAIRING, null)
        if (old == pairing && !newGrant) return
        if (old == null && !prefs.contains(KEY) && !prefs.contains(HELD)) return
        disconnect()
        val computer = pairing.substringBeforeLast('|')
        if (computer.substringAfter('|', "").isNotBlank() && old?.substringBeforeLast('|') == computer) {
            if (old != pairing) save(prefs.edit().putString(PAIRING, pairing))
            return
        }
        prefs.edit(commit = true) {
            remove(PAIRING); remove(HELD); remove(KEY)
            prefs.all.keys.filter { it.startsWith(LAST) }.forEach { remove(it) }
        }
    }

    @Synchronized fun waitingFor(pairing: String?): List<Press> =
        if (prefs.getString(PAIRING, null) == pairing) waiting else emptyList()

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
        const val LAST = "pendantLastPress."
        const val KEY = "pendantPresses"
        const val HURRY_MILLIS = 15_000L
    }
}
