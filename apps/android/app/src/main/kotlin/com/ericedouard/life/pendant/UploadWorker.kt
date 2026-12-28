package com.ericedouard.life.pendant

import android.content.Context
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
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.settings.phone.PhoneReport
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Sends what waits in the outbox. Android runs it once there is a network, again after a failure, and still after a
 * restart, whether or not the service lives. */
class UploadWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result = uploading.withLock {
        val store = Store.of(applicationContext)
        val startedAtMs = SystemClock.elapsedRealtime()
        store.pairing.look()
        val pairing = store.pairing.pairing
        val turn = turn(store.pendant.isSyncOn, isPaired = pairing != null, isUnread = Half.Voice in store.pairing.status.value.unread)
        if (turn != Turn.Send || pairing == null) return if (turn == Turn.Later) Result.retry() else Result.success()
        val clock = LimitlessClock(store.pendant)
        store.pendant.change { it.copy(isUploading = true) }
        val upload = try {
            attempt {
                Uploader(
                    pairing, store.outbox, applicationContext.cacheDir, store.voiceHttp(pairing),
                    clock, store.pendant.presses,
                    quietOutbox = store.quietOutbox,
                    quietPairingId = store.voicePairingId(pairing),
                    flushWakeCancels = store::flushPendingHeyLifeCancels,
                    refreshWakeHistory = store.presses::refreshAfterRefusal,
                    rebandFrom = store.pendant::rebandFrom,
                ).upload()
            }
        } finally {
            store.pendant.change { it.copy(isUploading = false) }
        }
        if (upload.getOrNull() == true) store.pendant.lastUpload = System.currentTimeMillis()
        store.pendant.change {
            it.copy(
                lastUpload = store.pendant.lastUpload.takeIf { t -> t > 0 },
                uploadError = upload.exceptionOrNull()?.let { e -> e.message ?: "The upload failed" },
                queued = store.outbox.count, awaitsNextPage = upload.isSuccess && store.outbox.files().any(clock::holdsBack),
            )
        }
        val presses = store.pendant.presses
        val result = if (upload.isSuccess && presses.waiting.isEmpty() &&
            presses.unmarked(store.voicePairingId(pairing)).isEmpty()
        ) Result.success() else Result.retry()
        val elapsedMs = (SystemClock.elapsedRealtime() - startedAtMs).coerceAtLeast(0L)
        store.reportProgress(
            PhoneReport.workerRun(
                worker = "upload",
                outcome = if (result is Result.Success) "ok" else "retry",
                attempt = runAttemptCount + 1,
                durationMs = elapsedMs,
                phoneBuild = store.phoneBuild,
            ),
        )
        result
    }

    internal enum class Turn { Send, Later, Nothing }

    companion object {
        private const val NAME = "pendant-upload"
        private val uploading = Mutex()

        /** Uploads what waits, if sync is on. `now`: a try that failed earlier isn't waited for; one under way goes on. `hasPaired`:
         * one under way may have found no pairing, so another follows it. So it does just after a press, and Android runs it at once. */
        fun start(context: Context, now: Boolean, hasPaired: Boolean = false) {
            val pendant = Store.of(context).pendant
            if (!pendant.isSyncOn) return
            val hasPressed = pendant.presses.isJustNow(System.currentTimeMillis())
            val work = OneTimeWorkRequestBuilder<UploadWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.LINEAR, 30, TimeUnit.SECONDS)
                .apply { if (hasPressed) setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST) }
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(NAME, policy(now || hasPressed, uploading.isLocked, mustFollow = hasPaired || hasPressed), work)
        }

        /** What a run does. Sync may have gone off since it was asked for: then nothing leaves. A pairing the phone can't read now is
         * tried again; with none, pairing starts an upload (`Store.pairing`). */
        internal fun turn(isSyncOn: Boolean, isPaired: Boolean, isUnread: Boolean) = when {
            !isSyncOn -> Turn.Nothing
            isPaired -> Turn.Send
            isUnread -> Turn.Later
            else -> Turn.Nothing
        }

        /** Replacing ends the wait after a failure, but would also break off an upload under way. */
        internal fun policy(now: Boolean, isUploading: Boolean, mustFollow: Boolean = false) = when {
            mustFollow && isUploading -> ExistingWorkPolicy.APPEND_OR_REPLACE
            now && !isUploading -> ExistingWorkPolicy.REPLACE
            else -> ExistingWorkPolicy.KEEP
        }

        fun stop(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(NAME)
        }
    }
}
