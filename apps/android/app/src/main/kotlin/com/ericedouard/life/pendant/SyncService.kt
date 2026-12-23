package com.ericedouard.life.pendant

import android.Manifest
import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.PowerManager
import android.text.format.DateFormat
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.Store
import com.ericedouard.life.connector.readLifeConversation
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The one `connectedDevice` foreground service that owns the pendant's link, for as long as sync is on: it holds it
 * while the pendant records all the same, else connects, copies and lets go (`RingDrain.Drained.recordsWhileHeld`).
 * A partial wakelock is held only while a copy moves; between copies the phone may sleep.
 */
class SyncService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var running: Job? = null

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        } catch (_: SecurityException) { // Nearby devices was taken back.
            return stop()
        } catch (_: ForegroundServiceStartNotAllowedException) { // Restarted by Android out of the background.
            return stop()
        }
        // Android may start it again after he turned sync off: never past his word.
        if (!Store.of(this).pendant.isSyncOn) return stop()
        if (running == null) {
            running = scope.launch {
                val store = Store.of(this@SyncService)
                store.pendant.status.update { it.copy(syncing = true, queued = store.outbox.count) }
                launch { keepLink(store) }
                launch { keepTelling(store) }
            }
        }
        return START_STICKY
    }

    private fun stop(): Int {
        stopSelf()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        // What is held is let go within its minute.
        scope.cancel()
        Store.of(this).pendant.status.update { it.copy(syncing = false, recorderConnected = false) }
    }

    /** Bluetooth off, or another Omi chosen, ends what runs and starts over. A service stopped and started again may
     * still be letting go: they never overlap. */
    private suspend fun keepLink(store: Store) = linkLock.withLock {
        val awake = wakeLock()
        combine(isBluetoothOn(), store.pendant.chosen) { isOn, omi -> isOn to omi }.distinctUntilChanged()
            .collectLatest { (isOn, omi) ->
                if (omi == null || !isOn) say(store, whyNoLink(isOn))
                else {
                    LinkKeeper(
                        // Already as it connects: the phone may sleep again before the link is set up.
                        open = { GattLink.open(this, omi, onConnected = { awake.acquire(AWAKE_MILLIS) }) },
                        serve = { link, settled -> serveOmi(store, link, omi, awake, settled) },
                        report = {
                            awake.release()
                            say(store, it.words())
                        },
                    ).hold()
                }
            }
    }

    private suspend fun serveOmi(store: Store, link: GattLink, address: String, awake: PowerManager.WakeLock, settled: () -> Unit) {
        val omi = OmiLink(link)
        omi.listen()
        while (true) {
            say(store, "Copying your recordings", isConnected = true)
            awake.acquire(AWAKE_MILLIS)
            omi.setClock(System.currentTimeMillis())
            var ready = 0
            val drained = RingDrain(omi, address, store.pendant, store.outbox) {
                // A minute at a time: a copy that stalls lets the phone sleep.
                awake.acquire(AWAKE_MILLIS)
                store.pendant.status.update { it.copy(queued = store.outbox.count) }
                val files = store.outbox.files().size
                if (files > ready) UploadWorker.start(this, now = false)
                ready = files
            }.run()
            settled()
            if (drained.records > 0) store.pendant.lastRecordAt = System.currentTimeMillis()
            store.pendant.status.update { it.copy(queued = store.outbox.count) }
            UploadWorker.start(this, now = drained.records > 0)
            say(store, copied(store, drained.records), isConnected = true)
            if (!drained.recordsWhileHeld) return
            awake.release()
            link.whileUp { delay(LinkKeeper.COPY_EVERY_MILLIS) }
        }
    }

    /** Connected is not the same as recording (#4635): a copy that brings nothing says since when. */
    private fun copied(store: Store, records: Int): String {
        val last = store.pendant.lastRecordAt.takeIf { it > 0 }?.let(::Date)
        return copiedWords(records, last?.let { "${DateFormat.getMediumDateFormat(this).format(it)}, ${DateFormat.getTimeFormat(this).format(it)}" })
    }

    private fun say(store: Store, words: String?, isConnected: Boolean = false) =
        store.pendant.status.update { it.copy(recorder = words ?: it.recorder, recorderConnected = isConnected) }

    private fun isBluetoothOn() = callbackFlow {
        val adapter = getSystemService(BluetoothManager::class.java).adapter
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                trySend(adapter.isEnabled)
            }
        }
        registerReceiver(receiver, IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED))
        send(adapter.isEnabled)
        awaitClose { unregisterReceiver(receiver) }
    }

    /** Android gets no push: this reads his thread every few minutes, and what he was not told yet is notified
     * (`ToldStore`). Unreachable or unpaired, the next turn looks again. */
    private suspend fun keepTelling(store: Store) {
        val awake = wakeLock()
        while (true) {
            store.api()?.let { api ->
                awake.acquire(AWAKE_MILLIS)
                attempt { store.told.notify(api.pairingId, api.readLifeConversation()) }
                awake.release()
            }
            delay(LinkKeeper.COPY_EVERY_MILLIS)
        }
    }

    /** Not reference-counted: released once is released, held or past its time. */
    private fun wakeLock() = getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "life:pendant").apply { setReferenceCounted(false) }

    private fun notification(): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("sync", "Sync", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, "sync")
            .setSmallIcon(R.drawable.ic_mark)
            .setContentTitle("Life")
            .setContentText("Omi sync is on")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }

    companion object {
        private val linkLock = Mutex()
        private const val AWAKE_MILLIS = 60_000L

        /** The one way in, from the app, a restart, an update or the pendant coming in range: only while the owner left sync on and
         * Nearby devices is still granted. Started twice, it goes on as it was. */
        fun start(context: Context) {
            if (!mayRun(Store.of(context).pendant.isSyncOn) { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }) return
            try {
                context.startForegroundService(Intent(context, SyncService::class.java))
            } catch (_: ForegroundServiceStartNotAllowedException) {
                // Out of the background without an exemption: opening the app starts it.
            }
        }

        internal fun mayRun(isSyncOn: Boolean, isGranted: (String) -> Boolean) =
            isSyncOn && isGranted(Manifest.permission.BLUETOOTH_SCAN) && isGranted(Manifest.permission.BLUETOOTH_CONNECT)
    }
}

/** Null: what was copied stays said. */
internal fun LinkState.words() = when (this) {
    LinkState.Waiting -> "Looking for your Omi"
    LinkState.LetGo -> null
    is LinkState.Failed -> when (cause) {
        is LinkLost -> "Your Omi disconnected"
        is TimeoutCancellationException -> "Your Omi didn’t answer"
        else -> cause.message ?: "Copying failed"
    }
}

internal fun whyNoLink(isBluetoothOn: Boolean) = if (isBluetoothOn) "Choose your Omi below" else "Bluetooth is off"

/** `last`: when a copy last brought something, as he reads it; null before any. */
internal fun copiedWords(records: Int, last: String?) = when {
    records > 0 -> "Copied $records records"
    last != null -> "Nothing new since $last"
    else -> "Nothing recorded yet"
}

/**
 * A failed step, for the screen. A timeout inside it (itself a `CancellationException`) is a failure; the caller being
 * stopped is not: it stops.
 */
internal suspend inline fun <T> attempt(block: () -> T): Result<T> =
    runCatching(block).onFailure { if (it is CancellationException) currentCoroutineContext().ensureActive() }
