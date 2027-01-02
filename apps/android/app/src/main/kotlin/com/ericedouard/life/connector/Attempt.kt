package com.ericedouard.life.connector

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/**
 * A failed step, for the screen. A timeout inside it (itself a `CancellationException`) is a failure; the caller being
 * stopped is not: it stops.
 */
internal suspend inline fun <T> attempt(block: () -> T): Result<T> =
    runCatching(block).onFailure { if (it is CancellationException) currentCoroutineContext().ensureActive() }

/** Whether a pendant is held here, on another paired phone, or nowhere — keeps `settings/` and `search/` decoupled from `pendant/`. */
enum class PendantPlace {
    Here,
    Elsewhere,
    None;

    companion object {
        /** "I don't use one" only hides pendant controls when no pendant is held here or elsewhere. */
        fun isEffectiveNoPendant(hasNoPendant: Boolean, place: PendantPlace): Boolean =
            hasNoPendant && place == None
    }
}

/** Pendant warning thresholds from phone settings so `pendant/` and `settings/` stay decoupled. */
interface PendantThresholds {
    val pendantBatteryWarning: Int?
    val pendantStorageWarning: Int?
}

/** Result of refreshing Life's `phone.androidSyncOn` setting. */
sealed interface SyncSettingRefresh {
    data object Failed : SyncSettingRefresh
    data class Loaded(val isOn: Boolean?) : SyncSettingRefresh
}

/** Narrow settings bridge for `SyncSwitch` so `pendant/` and `settings/` stay decoupled. */
interface SyncSettingBridge {
    fun carryOutAndroidSync(onChange: (Boolean) -> Unit): () -> Unit
    fun isAndroidSyncBusy(): Boolean
    suspend fun refreshAndroidSync(): SyncSettingRefresh
    fun shownAndroidSyncOn(): Boolean?
    suspend fun saveAndroidSyncOn(on: Boolean): Boolean
}
