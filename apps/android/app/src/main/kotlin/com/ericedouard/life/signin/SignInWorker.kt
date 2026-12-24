package com.ericedouard.life.signin

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.ericedouard.life.Store
import kotlinx.coroutines.flow.first

/** Holds the app awake while a sign-in step runs, as Android stops one he left within seconds. It carries nothing of the
 * sign-in: started again in a new process, it finds none and ends. */
class SignInWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        Store.of(applicationContext).signIns.flows.first { flows -> flows.values.none { it.isBusy } }
        return Result.success()
    }

    companion object {
        fun start(context: Context) {
            val work = OneTimeWorkRequestBuilder<SignInWorker>().setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST).build()
            WorkManager.getInstance(context).enqueue(work)
        }
    }
}
