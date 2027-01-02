package com.ericedouard.life.health

import android.content.Context
import android.content.SharedPreferences
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.maclink.PermissionRefusals
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient

/**
 * Owns Health Connect cursor state, permission access, foreground sync cooldown, and scheduled work.
 * Extracted from root `Store` so Health Connect orchestration lives in `health/`.
 */
class HealthGraph(
    private val context: Context,
    prefs: SharedPreferences,
    private val refusals: PermissionRefusals,
    private val scope: CoroutineScope,
    private val activeVoicePairing: () -> Pairing?,
    private val voicePairingIdOf: (Pairing) -> String,
    private val voiceHttpOf: (Pairing) -> OkHttpClient,
) {
    val store = HealthCursorStore(prefs)

    @Volatile private var lastForegroundAttemptMs: Long = 0L

    val access by lazy { HealthAccess(refusals) { HealthConnectReader.grantedPermissions(context) } }

    val sync by lazy {
        HealthSync(
            availability = { HealthConnectReader.availability(context) },
            grantedPermissions = { HealthConnectReader.grantedPermissions(context) },
            cursors = store,
            currentPairingId = { activeVoicePairing()?.let(voicePairingIdOf) },
            readSleep = { from, to -> HealthConnectReader.readSleep(context, from, to) },
            readWorkouts = { from, to, kcal -> HealthConnectReader.readWorkouts(context, from, to, kcal) },
        )
    }

    /** Reads what Health Connect allows, and starts reading his sleep and workouts once he has just allowed it. */
    suspend fun refresh(answer: Set<String>? = null) {
        if (!access.refresh(answer)) return
        store.setEnabled(true)
        HealthSyncWorker.schedule(context)
        HealthSyncWorker.syncNow(context)
    }

    /** Ensures hourly Health Connect work is scheduled and runs a throttled foreground sync when paired and enabled. */
    fun syncIfDue(context: Context) {
        val active = activeVoicePairing() ?: return
        if (!store.isEnabled.value) return
        HealthSyncWorker.schedule(context)
        val now = System.currentTimeMillis()
        if (now - lastForegroundAttemptMs < FOREGROUND_COOLDOWN_MS) return
        lastForegroundAttemptMs = now
        val expectedId = voicePairingIdOf(active)
        val api = HealthAPI(active, voiceHttpOf(active))
        scope.launch(Dispatchers.IO) {
            val outcome = sync.sync(expectedPairingId = expectedId) { chunk -> api.upload(chunk) }
            if (outcome is HealthSync.Outcome.Failed && lastForegroundAttemptMs == now) {
                lastForegroundAttemptMs = 0L
            }
        }
    }

    fun reset() {
        lastForegroundAttemptMs = 0L
        store.reset()
        HealthSyncWorker.cancel(context)
    }

    private companion object {
        const val FOREGROUND_COOLDOWN_MS = 5L * 60_000L
    }
}
