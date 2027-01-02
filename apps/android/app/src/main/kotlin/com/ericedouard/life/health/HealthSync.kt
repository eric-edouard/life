package com.ericedouard.life.health

import android.content.SharedPreferences
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Read-only Health Connect permission names declared in `AndroidManifest.xml`. */
object HealthPermissions {
    const val READ_SLEEP = "android.permission.health.READ_SLEEP"
    const val READ_EXERCISE = "android.permission.health.READ_EXERCISE"
    const val READ_ACTIVE_CALORIES_BURNED = "android.permission.health.READ_ACTIVE_CALORIES_BURNED"

    val ALL: Set<String> = setOf(READ_SLEEP, READ_EXERCISE, READ_ACTIVE_CALORIES_BURNED)
}

/** Whether Health Connect is ready on this device. */
enum class HealthAvailability {
    Available,
    UpdateRequired,
    Unavailable,
}

/** User-facing status shown in Setup and Settings > Phone > Permissions. */
enum class HealthStatus {
    Unavailable,
    UpdateRequired,
    /** Health Connect didn't say: neither on nor refused. */
    Unread,
    NeedsPermission,
    Refused,
    Off,
    Partial,
    On,
    ;

    val label: String
        get() = when (this) {
            Unavailable -> "Not available on this phone"
            UpdateRequired -> "Update Health Connect"
            Unread -> "Couldn’t check"
            NeedsPermission, Refused -> "Off"
            Off -> "Off in Life"
            Partial -> "On (partial)"
            On -> "On"
        }

    val isActive: Boolean get() = this == On || this == Partial

    companion object {
        fun of(availability: HealthAvailability, access: HealthAccess.State, isEnabled: Boolean): HealthStatus {
            if (availability == HealthAvailability.Unavailable) return Unavailable
            if (availability == HealthAvailability.UpdateRequired) return UpdateRequired
            if (!access.isAllowed) return if (access.isUnread) Unread else if (access.isRefused) Refused else NeedsPermission
            if (!isEnabled) return Off
            val hasBoth = HealthPermissions.READ_SLEEP in access.granted && HealthPermissions.READ_EXERCISE in access.granted
            return if (hasBoth) On else Partial
        }
    }
}

/**
 * Pairing-scoped sync preference and cursors only. Never stores raw health readings on disk or in backups.
 * Every key starts with `PREFIX`, listed in `PairingStore.OF_PAIRING`, and `reset()` also runs on voice re-pair/unpair.
 */
class HealthCursorStore(private val prefs: SharedPreferences) {
    private val _enabled = MutableStateFlow(prefs.getBoolean(KEY_ENABLED, true))
    val isEnabled: StateFlow<Boolean> = _enabled.asStateFlow()

    fun setEnabled(enabled: Boolean) {
        prefs.edit { putBoolean(KEY_ENABLED, enabled) }
        _enabled.value = enabled
        if (!enabled) clearCursors()
    }

    fun syncedThrough(kind: HealthKind): Long? {
        val key = cursorKey(kind)
        return if (prefs.contains(key)) prefs.getLong(key, 0L) else null
    }

    fun setSyncedThrough(kind: HealthKind, millis: Long) {
        prefs.edit { putLong(cursorKey(kind), millis) }
    }

    fun clearCursors() {
        prefs.edit {
            HealthKind.entries.forEach { remove(cursorKey(it)) }
        }
    }

    /** Clears opt-in toggle and cursors atomically on unpair or re-pair. */
    fun reset() {
        prefs.edit {
            remove(KEY_ENABLED)
            HealthKind.entries.forEach { remove(cursorKey(it)) }
        }
        _enabled.value = true
    }

    companion object {
        const val PREFIX = "health."
        const val KEY_ENABLED = "${PREFIX}enabled"
        fun cursorKey(kind: HealthKind): String = "${PREFIX}syncedThrough.${kind.wire}"
    }
}

/** Coordinates read-only Health Connect uploads: opt-in, permission, availability, and pairing guarded. */
class HealthSync(
    private val availability: () -> HealthAvailability,
    private val grantedPermissions: suspend () -> Set<String>,
    private val cursors: HealthCursorStore,
    private val currentPairingId: () -> String?,
    private val readSleep: suspend (fromMs: Long, toMs: Long) -> List<HealthMeasurement.Sleep>,
    private val readWorkouts: suspend (fromMs: Long, toMs: Long, includeCalories: Boolean) -> List<HealthMeasurement.Workout>,
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    private val lock = Mutex()

    sealed interface Outcome {
        data class Synced(val uploaded: Int) : Outcome
        data class Skipped(val reason: SkipReason) : Outcome
        data object Failed : Outcome
    }

    enum class SkipReason {
        Unpaired,
        Unavailable,
        OptedOut,
        NoPermission,
        BackgroundRestricted,
        PairingChanged,
    }

    /**
     * Reads granted kinds past each kind's acknowledged cursor (with 7-day overlap) and uploads chunks of up to 1000.
     * Advances a kind's cursor only after the server accepts the chunk and only if the pairing id stayed identical.
     * Rejects mismatched [expectedPairingId] before reading or uploading to prevent TOCTOU cross-pairing leaks.
     */
    suspend fun sync(
        expectedPairingId: String? = null,
        upload: (suspend (List<HealthMeasurement>) -> Unit)?,
    ): Outcome = lock.withLock {
        val pairingId = currentPairingId() ?: return Outcome.Skipped(SkipReason.Unpaired)
        if (expectedPairingId != null && pairingId != expectedPairingId) {
            return Outcome.Skipped(SkipReason.PairingChanged)
        }
        if (upload == null) return Outcome.Skipped(SkipReason.Unpaired)
        if (availability() != HealthAvailability.Available) return Outcome.Skipped(SkipReason.Unavailable)
        if (!cursors.isEnabled.value) return Outcome.Skipped(SkipReason.OptedOut)

        val granted = try {
            grantedPermissions()
        } catch (_: SecurityException) {
            return Outcome.Skipped(SkipReason.BackgroundRestricted)
        } catch (_: Exception) {
            return Outcome.Failed
        }
        val canSleep = HealthPermissions.READ_SLEEP in granted
        val canWorkout = HealthPermissions.READ_EXERCISE in granted
        val canCalories = HealthPermissions.READ_ACTIVE_CALORIES_BURNED in granted
        if (!canSleep && !canWorkout) return Outcome.Skipped(SkipReason.NoPermission)

        val endMs = nowMs()
        var uploaded = 0
        var anyFailed = false

        suspend fun syncKind(kind: HealthKind, read: suspend (Long, Long) -> List<HealthMeasurement>) {
            val startMs = HealthMeasurement.queryStartOf(cursors.syncedThrough(kind), endMs)
            if (startMs >= endMs) return
            val measurements = try {
                read(startMs, endMs)
            } catch (_: SecurityException) {
                throw BackgroundRestrictedSignal()
            } catch (_: Exception) {
                anyFailed = true
                return
            }
            val chunks = HealthMeasurement.chunksOf(measurements)
            var currentCursor = cursors.syncedThrough(kind)
            for (chunk in chunks) {
                if (currentPairingId() != pairingId || !cursors.isEnabled.value) {
                    throw PairingChangedSignal()
                }
                try {
                    upload(chunk)
                } catch (_: Exception) {
                    anyFailed = true
                    return
                }
                if (currentPairingId() != pairingId || !cursors.isEnabled.value) {
                    throw PairingChangedSignal()
                }
                val chunkEnd = chunk.last().endAtMs
                val nextCursor = maxOf(currentCursor ?: chunkEnd, chunkEnd)
                cursors.setSyncedThrough(kind, nextCursor)
                currentCursor = nextCursor
                uploaded += chunk.size
            }
        }

        try {
            if (canSleep) syncKind(HealthKind.Sleep, readSleep)
            if (canWorkout) syncKind(HealthKind.Workout) { from, to -> readWorkouts(from, to, canCalories) }
        } catch (_: BackgroundRestrictedSignal) {
            return Outcome.Skipped(SkipReason.BackgroundRestricted)
        } catch (_: PairingChangedSignal) {
            return Outcome.Skipped(SkipReason.PairingChanged)
        }

        if (anyFailed) Outcome.Failed else Outcome.Synced(uploaded)
    }

    private class PairingChangedSignal : Exception()
    private class BackgroundRestrictedSignal : Exception()
}
