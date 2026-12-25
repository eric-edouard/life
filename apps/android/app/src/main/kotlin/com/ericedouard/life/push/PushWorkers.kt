package com.ericedouard.life.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.ericedouard.life.Store
import com.ericedouard.life.pendant.attempt
import com.ericedouard.life.settings.phone.PhoneReport
import java.util.concurrent.TimeUnit

/** Gives this phone's token to his computer, or deletes it (`PushToken`), once there is a network. */
class PushTokenWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val store = Store.of(applicationContext)
        val startedAtMs = SystemClock.elapsedRealtime()
        val result = ending(attempt { store.pushToken.settle() }.isSuccess)
        reportWorkerRun(store, "push_token", result, startedAtMs)
        return result
    }

    companion object {
        fun start(context: Context) = startOnce<PushTokenWorker>(context, "push-token")
    }
}

/** Reads what a push was about when his computer did not answer in time (`PushWake`). */
class NewsWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val store = Store.of(applicationContext)
        val startedAtMs = SystemClock.elapsedRealtime()
        store.pairing.look()
        if (!store.pairing.status.value.isPairedWithLife) return Result.success()
        val result = ending(store.api()?.let { store.tellNews(it).isSuccess } == true)
        reportWorkerRun(store, "news", result, startedAtMs)
        return result
    }

    companion object {
        fun start(context: Context) = startOnce<NewsWorker>(context, "push-news")
    }
}

/** He turned Life's notifications off or on in Android's settings: the token goes, or comes. */
class NotificationsSwitchReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = PushTokenWorker.start(context)
}

private fun CoroutineWorker.reportWorkerRun(
    store: Store,
    worker: String,
    result: androidx.work.ListenableWorker.Result,
    startedAtMs: Long,
) {
    val outcome = when (result) {
        is androidx.work.ListenableWorker.Result.Success -> "ok"
        is androidx.work.ListenableWorker.Result.Retry -> "retry"
        else -> "failed"
    }
    val elapsedMs = (SystemClock.elapsedRealtime() - startedAtMs).coerceAtLeast(0L)
    store.reportProgress(
        PhoneReport.workerRun(
            worker = worker,
            outcome = outcome,
            attempt = runAttemptCount + 1,
            durationMs = elapsedMs,
            phoneBuild = store.phoneBuild,
        ),
    )
}

/** Tried again for a few hours, no more: the app coming forward, or the next push, starts it over. */
private fun CoroutineWorker.ending(isDone: Boolean) = when {
    isDone -> androidx.work.ListenableWorker.Result.success()
    runAttemptCount < TRIES -> androidx.work.ListenableWorker.Result.retry()
    else -> androidx.work.ListenableWorker.Result.failure()
}

private const val TRIES = 8

/** One of a kind at a time: a new start takes the place of one that waits, or works on what has changed since. */
private inline fun <reified W : CoroutineWorker> startOnce(context: Context, name: String) {
    val work = OneTimeWorkRequestBuilder<W>()
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
        .build()
    WorkManager.getInstance(context).enqueueUniqueWork(name, ExistingWorkPolicy.REPLACE, work)
}
