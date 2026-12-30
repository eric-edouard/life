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
            val cutoff = now() - DAY_MILLIS
            val fresh = saved.filter { (it.wakeStart ?: it.press.at) >= cutoff }
            if (fresh.size != saved.size) save(prefs.edit().putString(HELD, Json.encodeToString(fresh)))
            return fresh
        }

    private val paused: List<Press>
        get() {
            val saved = prefs.getString(PAUSED, null)?.let { Json.decodeFromString<List<Press>>(it) } ?: return emptyList()
            val cutoff = now() - DAY_MILLIS
            val fresh = saved.filter { it.at >= cutoff }
            if (fresh.size != saved.size) save(prefs.edit().putString(PAUSED, Json.encodeToString(fresh)))
            return fresh
        }

    private val unknown: List<Press>
        get() {
            val saved = prefs.getString(UNKNOWN, null)?.let { Json.decodeFromString<List<Press>>(it) } ?: return emptyList()
            val cutoff = now() - DAY_MILLIS
            val fresh = saved.filter { it.at >= cutoff }
            if (fresh.size != saved.size) save(prefs.edit().putString(UNKNOWN, Json.encodeToString(fresh)))
            return fresh
        }

    /** One disk transaction before a wake can close or an upload can see a press. */
    @Synchronized fun receive(
        report: ButtonReport,
        pairing: String?,
        wakeStart: Long?,
        wakeEnd: Long? = null,
        expectedGeneration: Long = generation,
        mode: PressMode = PressMode.Recording,
    ): AcceptedPress? {
        if (generation != expectedGeneration || pairing == null) return null
        val same = prefs.getString(PAIRING, null) == pairing
        val key = LAST + report.device
        val previous = if (same) prefs.getString(key, null)?.let { Json.decodeFromString<PressClock>(it) } else null
        val accepted = report.accept(previous, wakeStart, mode)?.copy(wakeEnd = wakeEnd)
        if (accepted == null) {
            // A suppressed repeat becomes the first firmware status on the next link.
            if (previous != null && report.event != null && report.event != previous.event) {
                save(prefs.edit().putString(key, Json.encodeToString(previous.copy(event = report.event))))
            }
            return null
        }
        val edit = prefs.edit().putString(PAIRING, pairing)
        if (!same) {
            edit.remove(HELD).remove(KEY).remove(PAUSED).remove(UNKNOWN)
            prefs.all.keys.filter { it.startsWith(LAST) }.forEach { edit.remove(it) }
        }
        edit.putString(key, Json.encodeToString(PressClock(report.at, report.elapsedMs, report.event)))
        if (wakeStart != null) {
            edit.putString(HELD, Json.encodeToString((if (same) held else emptyList()) + accepted))
        } else {
            when (mode) {
                PressMode.Paused -> {
                    // Paused presses never enter the recording upload queue.
                    edit.putString(PAUSED, Json.encodeToString((if (same) paused else emptyList()) + accepted.press))
                }
                PressMode.Recording -> {
                    edit.putString(KEY, Json.encodeToString((if (same) waiting else emptyList()) + accepted.press))
                }
                PressMode.Unknown -> {
                    // Unknown enters the recording queue at once AND stays pending until first mode evidence.
                    edit.putString(KEY, Json.encodeToString((if (same) waiting else emptyList()) + accepted.press))
                    edit.putString(UNKNOWN, Json.encodeToString((if (same) unknown else emptyList()) + accepted.press))
                }
            }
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

    @Synchronized fun pausedFor(pairing: String?): List<Press> =
        if (pairing != null && prefs.getString(PAIRING, null) == pairing) paused else emptyList()

    @Synchronized fun unknownFor(pairing: String?): List<Press> =
        if (pairing != null && prefs.getString(PAIRING, null) == pairing) unknown else emptyList()

    /** Life has these: none is owed to it as paused any more, nor can a later pause claim one. */
    @Synchronized fun landed(pairing: String?, ids: Set<String>) {
        if (pairing == null || prefs.getString(PAIRING, null) != pairing) return
        for ((key, current) in listOf(PAUSED to paused, UNKNOWN to unknown)) {
            val next = current.filterNot { it.id in ids }
            if (next.size != current.size) save(prefs.edit().putString(key, Json.encodeToString(next)))
        }
    }

    /** First fresh mode evidence resolves unknown presses. Paused moves them to `PAUSED` under the same id; one held under a
     * wake keeps the mode for its release. */
    @Synchronized fun resolveUnknown(pairing: String?, mode: PressMode): List<Press> {
        if (pairing == null || prefs.getString(PAIRING, null) != pairing || mode == PressMode.Unknown) return emptyList()
        val holds = held
        if (holds.any { it.mode == PressMode.Unknown }) {
            save(prefs.edit().putString(HELD, Json.encodeToString(holds.map { if (it.mode == PressMode.Unknown) it.copy(mode = mode) else it })))
        }
        val current = unknown
        if (current.isEmpty()) return emptyList()
        val edit = prefs.edit().putString(UNKNOWN, Json.encodeToString(emptyList<Press>()))
        if (mode == PressMode.Paused) {
            val existingIds = paused.mapTo(mutableSetOf()) { it.id }
            val toAdd = current.filter { it.id !in existingIds }
            edit.putString(PAUSED, Json.encodeToString(paused + toAdd))
            save(edit)
            return toAdd
        }
        save(edit)
        return emptyList()
    }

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

    /** Move to the appropriate queue only on a definite false wake, keeping the original id, clock, and mode. */
    @Synchronized fun resolve(pairing: String, wakeStart: Long, isFalseWake: Boolean): List<AcceptedPress> {
        if (prefs.getString(PAIRING, null) != pairing) return emptyList()
        val (matched, rest) = held.partition { it.wakeStart == wakeStart }
        if (matched.isEmpty()) return emptyList()
        val edit = prefs.edit().putString(HELD, Json.encodeToString(rest))
        if (isFalseWake) {
            val pausedMatches = matched.filter { it.mode == PressMode.Paused }.map { it.press }
            val recordingMatches = matched.filter { it.mode != PressMode.Paused }.map { it.press }
            val unknownMatches = matched.filter { it.mode == PressMode.Unknown }.map { it.press }
            if (pausedMatches.isNotEmpty()) edit.putString(PAUSED, Json.encodeToString(paused + pausedMatches))
            if (recordingMatches.isNotEmpty()) edit.putString(KEY, Json.encodeToString(waiting + recordingMatches))
            if (unknownMatches.isNotEmpty()) edit.putString(UNKNOWN, Json.encodeToString(unknown + unknownMatches))
        }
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
        if (old == null && !prefs.contains(KEY) && !prefs.contains(HELD) && !prefs.contains(PAUSED) && !prefs.contains(UNKNOWN)) return
        disconnect()
        val computer = pairing.substringBeforeLast('|')
        if (computer.substringAfter('|', "").isNotBlank() && old?.substringBeforeLast('|') == computer) {
            if (old != pairing) save(prefs.edit().putString(PAIRING, pairing))
            return
        }
        prefs.edit(commit = true) {
            remove(PAIRING); remove(HELD); remove(KEY); remove(PAUSED); remove(UNKNOWN)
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
        const val PAUSED = "pendantPausedPresses"
        const val UNKNOWN = "pendantUnknownPresses"
        const val PAIRING = "pendantPressPairing"
        const val LAST = "pendantLastPress."
        const val KEY = "pendantPresses"
        const val HURRY_MILLIS = 15_000L
        const val DAY_MILLIS = 86_400_000L
    }
}
