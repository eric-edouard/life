package com.ericedouard.life.settings

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonElement

/** How his tap on a setting ended. */
sealed interface SettingSave {
    data object Saved : SettingSave
    /** Life's reason, in words. */
    data class Refused(val why: String) : SettingSave
    /** The answer was lost, and Life could not be asked what it holds: kept or not, nobody here knows. */
    data class Unknown(val why: String) : SettingSave
    /** A newer pick of the same setting took its place before it was sent: Life never had this one. */
    data object Passed : SettingSave
}

/** His changes of one setting, sent one after the other: side by side, an older one landing late would be what Life
 * keeps. One setting never waits for another. Used from one thread. */
class SettingSaves {
    private val turns = mutableMapOf<String, Mutex>()
    private val newestPick = mutableMapOf<String, Int>()

    private fun turn(key: String) = turns.getOrPut(key, ::Mutex)

    fun isBusy(key: String): Boolean = turns[key]?.isLocked == true

    /** His pick of a whole value: only the newest matters, so one passed by a newer pick while it waited is not sent.
     * `send` says how it ended. */
    suspend fun pick(key: String, send: suspend () -> SettingSave): SettingSave {
        val mine = (newestPick[key] ?: 0) + 1
        newestPick[key] = mine
        return turn(key).withLock { if (newestPick[key] == mine) send() else SettingSave.Passed }
    }

    /** His change of one part of a value that holds several (one source of all of them): made in its turn to what Life
     * holds then (`read`, null when it can't be read), never to what the screen showed at his tap, and never passed. */
    suspend fun change(
        key: String, read: suspend () -> JsonElement?, by: (JsonElement) -> JsonElement, send: suspend (JsonElement) -> SettingSave,
    ): SettingSave = turn(key).withLock {
        val held = read() ?: return@withLock SettingSave.Refused(UNREAD)
        val next = by(held)
        if (next == held) SettingSave.Saved else send(next)
    }

    companion object {
        const val UNREAD = "Life couldn’t read this setting, so nothing changed. Try again."
    }
}
