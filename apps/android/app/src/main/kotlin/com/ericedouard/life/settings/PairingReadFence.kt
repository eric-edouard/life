package com.ericedouard.life.settings

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError

/**
 * Pairing-scoped read/write ordering fence shared by Settings models (`SettingsModel`, `InstructionsModel`,
 * `AgentsModel`, `ChatFiltersModel`, `NetworksModel`, `ConnectedLivesModel`).
 *
 * Ensures a pairing change resets all held state, an older read never overwrites a newer landed read, and a read
 * started before Life answered a write never overwrites post-write state. Used from the main thread.
 */
internal class PairingReadFence(
    private val api: () -> LifeAPI?,
    private val onReset: () -> Unit,
) {
    private var pairingId: String? = null
    private var asked = 0
    private val landed = mutableMapOf<String, Int>()
    private var answered = 0
    private var shownAfter = 0

    /** Current [LifeAPI], resetting model state whenever the active pairing changes. */
    fun current(): LifeAPI? {
        val next = api()
        if (next?.pairingId != pairingId) reset(next?.pairingId)
        return next
    }

    /** Explicitly resets held pairing state (e.g. `ConnectedLivesModel.forget`). */
    fun reset(nextPairingId: String? = null) {
        pairingId = nextPairingId
        landed.clear()
        onReset()
    }

    /** True while [candidate] is still the active pairing. */
    fun holds(candidate: LifeAPI): Boolean = current()?.pairingId == candidate.pairingId

    /** Records that Life answered a write; returns the new write epoch. */
    fun markAnswered(): Int = ++answered

    /** True when the last accepted read on the default stream started after every answered write so far. */
    val isUpToDate: Boolean get() = shownAfter == answered

    /** True when the last accepted read on the default stream started at or after write epoch [write]. */
    fun hasReadSince(write: Int): Boolean = shownAfter >= write

    /**
     * Runs one fenced read for [api] under stream [key] (default `""`).
     * - On [LifeError]: invokes [onError] only while [api] still holds, then returns `null`.
     * - On success: returns `null` if [api] no longer holds; if this read is strictly newer than the last landed read
     *   for [key] and no write was answered since it began, advances `landed` (and `shownAfter` for `key == ""`),
     *   invokes [onAccept], and returns the value; otherwise invokes [onStale].
     */
    suspend fun <T> read(
        api: LifeAPI,
        key: String = "",
        fetch: suspend () -> T,
        onError: (error: LifeError, isLatest: Boolean) -> Unit,
        onAccept: (value: T, landedToken: Int) -> Unit,
        onStale: (value: T, outpacedByNewerRead: Boolean) -> T? = { _, _ -> null },
    ): T? {
        val mine = ++asked
        val after = answered
        val value = try {
            fetch()
        } catch (e: LifeError) {
            if (holds(api)) onError(e, mine > (landed[key] ?: 0))
            return null
        }
        if (!holds(api)) return null
        val prevLanded = landed[key] ?: 0
        if (after == answered && mine > prevLanded) {
            landed[key] = mine
            if (key.isEmpty()) shownAfter = after
            onAccept(value, mine)
            return value
        }
        return onStale(value, after == answered && mine <= prevLanded)
    }
}
