package com.ericedouard.life.dictation

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.ericedouard.life.Store
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pendant.UploadWorker
import java.util.concurrent.TimeUnit

/** Tells his computer when he dictated (`QuietRanges`), as soon as there is a network, whether or not the pendant syncs with
 * this phone; then the pendant's pages that waited behind go. */
class QuietRangeWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val store = Store.of(applicationContext)
        store.pairing.look()
        if (!store.tellQuietRanges()) return Result.retry()
        UploadWorker.start(applicationContext, now = true)
        return if (Half.Voice in store.pairing.status.value.unread) Result.retry() else Result.success()
    }

    companion object {
        fun start(context: Context) {
            val work = OneTimeWorkRequestBuilder<QuietRangeWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.LINEAR, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork("quiet-ranges", ExistingWorkPolicy.REPLACE, work)
        }
    }
}
