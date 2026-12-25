package com.ericedouard.life.health

import android.content.Context
import android.os.SystemClock
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.ericedouard.life.Store
import com.ericedouard.life.maclink.AppMacLink
import com.ericedouard.life.settings.phone.PhoneReport
import java.util.concurrent.TimeUnit

/** Hourly read-only Health Connect sync worker (C149). Stops cleanly when unpaired, opted out, or revoked. */
class HealthSyncWorker(
    context: Context,
    parameters: WorkerParameters,
) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val store = Store.of(applicationContext)
        val startedAtMs = SystemClock.elapsedRealtime()
        store.pairing.look()
        val pairing = store.pairing.pairing ?: return Result.success()
        if (!store.healthStore.isEnabled.value) return Result.success()
        val expectedPairingId = store.voicePairingId(pairing)
        val api = HealthAPI(pairing, AppMacLink.of(applicationContext).client(pairing.macLink))
        val result = when (store.healthSync.sync(expectedPairingId = expectedPairingId) { chunk -> api.upload(chunk) }) {
            is HealthSync.Outcome.Synced -> Result.success()
            is HealthSync.Outcome.Skipped -> Result.success()
            HealthSync.Outcome.Failed -> Result.retry()
        }
        val elapsedMs = (SystemClock.elapsedRealtime() - startedAtMs).coerceAtLeast(0L)
        store.reportProgress(
            PhoneReport.workerRun(
                worker = "health_sync",
                outcome = if (result is Result.Success) "ok" else "retry",
                attempt = runAttemptCount + 1,
                durationMs = elapsedMs,
                phoneBuild = store.phoneBuild,
            ),
        )
        return result
    }

    companion object {
        private const val PERIODIC_NAME = "health-connect-hourly"
        private const val IMMEDIATE_NAME = "health-connect-now"

        /** Schedules hourly sync once paired and opted in. */
        fun schedule(context: Context) {
            val work = PeriodicWorkRequestBuilder<HealthSyncWorker>(1, TimeUnit.HOURS)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.LINEAR, 5, TimeUnit.MINUTES)
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC_NAME, ExistingPeriodicWorkPolicy.KEEP, work)
        }

        /** Triggers one immediate sync (after granting permissions or turning the toggle back on). */
        fun syncNow(context: Context) {
            val work = OneTimeWorkRequestBuilder<HealthSyncWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.LINEAR, 1, TimeUnit.MINUTES)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(IMMEDIATE_NAME, ExistingWorkPolicy.REPLACE, work)
        }

        /** Cancels pending and hourly health syncs on opt-out or unpair. */
        fun cancel(context: Context) {
            val manager = WorkManager.getInstance(context)
            manager.cancelUniqueWork(PERIODIC_NAME)
            manager.cancelUniqueWork(IMMEDIATE_NAME)
        }
    }
}
