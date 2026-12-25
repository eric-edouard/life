package com.ericedouard.life.signin

import android.content.Context
import android.os.SystemClock
import androidx.work.CoroutineWorker
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.ericedouard.life.Store
import com.ericedouard.life.settings.phone.PhoneReport
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first

/** Holds the app awake while a sign-in, admin approval, or unlock runs, as Android stops one he left within seconds.
 * It carries nothing of any of them: started again in a new process, it finds none and ends. */
class SignInWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val store = Store.of(applicationContext)
        val startedAtMs = SystemClock.elapsedRealtime()
        combine(store.signIns.flows, store.adminRuns.flows, store.unlockStore.isBusyFlow) { s, a, u ->
            s.values.none { it.isBusy } && a.values.none { it.isBusy } && !u
        }.first { it }
        val elapsedMs = (SystemClock.elapsedRealtime() - startedAtMs).coerceAtLeast(0L)
        store.reportProgress(
            PhoneReport.workerRun(
                worker = "sign_in",
                outcome = "ok",
                attempt = runAttemptCount + 1,
                durationMs = elapsedMs,
                phoneBuild = store.phoneBuild,
            ),
        )
        return Result.success()
    }

    companion object {
        fun start(context: Context) {
            val work = OneTimeWorkRequestBuilder<SignInWorker>().setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST).build()
            WorkManager.getInstance(context).enqueue(work)
        }
    }
}
