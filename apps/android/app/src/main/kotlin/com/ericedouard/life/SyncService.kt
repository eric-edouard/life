package com.ericedouard.life

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.PowerManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * The `connectedDevice` foreground service that keeps the Omi drained: every `CYCLE_MILLIS`, one drain, then the
 * outbox goes up. A partial wakelock is held only while a cycle runs; between cycles the phone may sleep, and Doze may
 * stretch the wait, which only delays the next drain: the Omi keeps recording into its ring meanwhile.
 */
class SyncService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var running: Job? = null

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        if (running == null) running = scope.launch { loop() }
        return START_STICKY
    }

    override fun onDestroy() {
        scope.cancel()
        Store.of(this).pendant.status.update { it.copy(syncing = false, recorderConnected = false) }
    }

    private suspend fun loop() {
        val store = Store.of(this)
        val outbox = Outbox(filesDir)
        // Not reference-counted: a cycle past the timeout releases nothing instead of throwing.
        val lock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "life:drain").apply { setReferenceCounted(false) }
        store.pendant.status.update { it.copy(syncing = true, waiting = outbox.waiting(store.pairing.pairing?.computer)) }
        while (scope.isActive) {
            // A service stopped and started again may still be finishing its last cycle: they never overlap.
            cycleLock.withLock {
                lock.acquire(CYCLE_TIMEOUT_MILLIS)
                try {
                    cycle(store, outbox)
                } finally {
                    lock.release()
                }
            }
            delay(CYCLE_MILLIS)
        }
    }

    private suspend fun cycle(store: Store, outbox: Outbox) {
        val recorder = attempt {
            OmiDrain(this, store.pendant, outbox, store.pairing.pairing?.computer).run {
                store.pendant.status.update { it.copy(recorder = "Draining", recorderConnected = true) }
            }
        }.fold({ "Drained $it records" }, { if (it is TimeoutCancellationException) "Timed out" else "Lost: ${it.message}" })
        store.pendant.status.update { it.copy(recorder = recorder, recorderConnected = false, waiting = outbox.waiting(store.pairing.pairing?.computer)) }
        val pairing = store.pairing.pairing ?: return
        val upload = attempt { Uploader(pairing, outbox, cacheDir, store.pendant::rebandFrom).upload() }
        if (upload.getOrNull() == true) store.pendant.lastUpload = System.currentTimeMillis()
        store.pendant.status.update {
            it.copy(lastUpload = store.pendant.lastUpload.takeIf { t -> t > 0 }, uploadError = upload.exceptionOrNull()?.message, waiting = outbox.waiting(store.pairing.pairing?.computer))
        }
    }

    private fun notification(): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("sync", "Sync", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, "sync")
            .setSmallIcon(R.drawable.ic_mark)
            .setContentTitle("Life")
            .setContentText("Keeping the Omi drained")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }

    companion object {
        private val cycleLock = Mutex()
        private const val CYCLE_MILLIS = 5 * 60_000L
        private const val CYCLE_TIMEOUT_MILLIS = 10 * 60_000L

        /** Outlives the sheet he taps in. */
        private val claims = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        /** His tap: the records of no computer (`unlinked`), or those of another one, are `to`'s and go with the next
         * cycle, those the Omi still holds too. After the cycle under way, which still writes its files. */
        fun claim(context: Context, to: String, unlinked: Boolean) {
            val store = Store.of(context)
            val whose = { computer: String? -> if (unlinked) computer == null else computer != null }
            store.pendant.status.update { it.copy(claiming = true) }
            claims.launch {
                val claimed = attempt {
                    cycleLock.withLock {
                        Outbox(context.filesDir).claim(to, whose)
                        store.pendant.ringOwners = store.pendant.ringOwners.claimed(to, whose)
                    }
                }
                store.pendant.status.update { it.copy(claiming = false, uploadError = claimed.exceptionOrNull()?.message ?: it.uploadError) }
                count(context)
            }
        }

        /** What waits, counted for the pairing held now: Recorder asks as it opens, with sync off too. */
        suspend fun count(context: Context) = withContext(Dispatchers.IO) {
            val store = Store.of(context)
            val waiting = Outbox(context.filesDir).waiting(store.pairing.pairing?.computer)
            store.pendant.status.update { it.copy(waiting = waiting) }
        }
    }
}

/**
 * A failed step, for the screen. A timeout inside it (itself a `CancellationException`) is a failure; the caller being
 * stopped is not: it stops.
 */
internal suspend inline fun <T> attempt(block: () -> T): Result<T> =
    runCatching(block).onFailure { if (it is CancellationException) currentCoroutineContext().ensureActive() }
