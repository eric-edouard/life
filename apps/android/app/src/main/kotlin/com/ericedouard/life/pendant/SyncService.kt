package com.ericedouard.life.pendant

import com.ericedouard.life.press.ButtonReport
import com.ericedouard.life.press.PressMode

import android.Manifest
import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.PowerManager
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.Store
import com.ericedouard.life.connection.ComputerReach
import com.ericedouard.life.location.LocationRecorder
import com.ericedouard.life.location.mayLocate
import com.ericedouard.life.settings.phone.HeartbeatSchedule
import com.ericedouard.life.shell.Shortcuts
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The one foreground service (`connectedDevice`, and `location` once he allowed it) that owns the pendant's link, for as long as sync is on: it holds it
 * while the pendant records all the same, else connects, copies and lets go (`RingDrain.Drained.recordsWhileHeld`).
 * A partial wakelock is held only while a copy moves; between copies the phone may sleep.
 */
class SyncService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var pendantJob: Job? = null
    private var locationJob: Job? = null
    private val locator by lazy { LocationRecorder(this, Store.of(this), wakeLock(), isAllowed = ::isLocating) }

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val store = Store.of(this)
        // Taken back (Android ends the app then, and starts this again): what waited goes, even if the next line stops us.
        if (!mayLocate()) store.fixes.clear()
        val wantsPendant = maySyncPendant(this)
        val wantsLocation = mayLocateInService(this)
        if (!wantsPendant && !wantsLocation) return stop()
        try {
            goForeground(wantsPendant, wantsLocation)
        } catch (_: SecurityException) {
            if (wantsPendant) store.reach.forget()
            return stop()
        } catch (_: ForegroundServiceStartNotAllowedException) { // Restarted by Android out of the background.
            return stop()
        }
        if (wantsPendant) {
            if (pendantJob == null) {
                pendantJob = scope.launch {
                    store.pendant.change { it.copy(syncing = true, queued = store.outbox.count) }
                    launch { keepLink(store) }
                    launch { keepLight(store) }
                    launch { keepTelling(store) }
                    launch { keepHeartbeat(store) }
                    launch { wakeLock().let { awake -> store.omiUpdater.keepTime { awake.acquire(UPDATE_AWAKE_MILLIS) } } }
                }
            }
        } else {
            pendantJob?.cancel()
            pendantJob = null
            store.pendant.change { it.copy(syncing = false, link = PendantLink.Away, apartSince = null, failure = null, catchUp = null) }
        }
        if (wantsLocation) {
            if (locationJob == null) {
                locationJob = scope.launch {
                    launch {
                        store.locationSwitch.isEnabled.collect { enabled ->
                            locator.look()
                            if (!enabled && !maySyncPendant(this@SyncService)) stopSelf()
                        }
                    }
                    launch { locator.run() }
                }
            }
            locator.look()
        } else {
            locationJob?.cancel()
            locationJob = null
        }
        return START_STICKY
    }

    /** Passes ONLY the active job's Android 14+ foreground service type so locating without a pendant never asks for
     * `connectedDevice` (which would throw `SecurityException` when Nearby devices is not granted). */
    private fun goForeground(wantsPendant: Boolean, wantsLocation: Boolean) {
        val connected = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
        val location = ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
        when {
            wantsPendant && wantsLocation -> {
                val note = notification("Pendant sync is on", forPendant = true)
                try {
                    startForeground(1, note, connected or location)
                } catch (_: SecurityException) {
                    // Background start with foreground-only location permission: keep pendant sync running.
                    startForeground(1, note, connected)
                }
            }
            wantsPendant -> startForeground(1, notification("Pendant sync is on", forPendant = true), connected)
            else -> startForeground(1, notification("Remembering places", forPendant = false), location)
        }
    }

    private fun isLocating() = (foregroundServiceType and ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION) != 0

    private fun stop(): Int {
        stopSelf()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        // What is held is let go within its minute.
        scope.cancel()
        Store.of(this).omiUpdater.stopped()
        Store.of(this).pendant.change { it.copy(syncing = false, link = PendantLink.Away, apartSince = null, failure = null, catchUp = null) }
    }

    /** A service stopped and started again may still be letting go: they never overlap. */
    private suspend fun keepLink(store: Store) = linkLock.withLock {
        val awake = wakeLock()
        followLink(isBluetoothOn(this), store.pendant, store.pendantAlerts) { omi ->
            val kind = store.pendant.kind
            pendantKeeper(
                store.pendant, store.pendantAlerts,
                // Awake already as it connects: the phone may sleep again before the link is set up.
                open = {
                    // Its last link is let go of, and no other opens meanwhile.
                    store.omiUpdater.send(omi) { image -> McuMgrUpload(this, omi, image) }
                    GattLink.open(this, omi, kind, onConnected = { awake.acquire(AWAKE_MILLIS) })
                },
                serve = { link, settled ->
                    when (kind) {
                        PendantKind.Omi -> serveOmi(store, link, omi, awake, settled)
                        PendantKind.Limitless -> serveLimitless(store, link, omi, awake, settled)
                    }
                },
                rest = awake::release,
                pause = { millis -> store.omiUpdater.waitMillis?.let { delay(minOf(it, millis)) } ?: store.pendant.nextCopy.pause(millis) },
            ).hold()
        }
    }

    private suspend fun serveOmi(store: Store, link: GattLink, address: String, awake: PowerManager.WakeLock, settled: () -> Unit) {
        val omi = OmiLink(link)
        val copies = OmiCopies(
            address, store.pendant, store.outbox, store.pendantAlerts,
            stayAwake = { awake.acquire(AWAKE_MILLIS) }, upload = { UploadWorker.start(this, now = it) }, phoneFree = filesDir::getUsableSpace,
            wantedLight = { store.settings.phone.value.wantedLight },
        )
        val updater = store.omiUpdater
        // This link is newer than an update that ended: its version says how. Asked again after each copy until it answers.
        suspend fun readOutcome() {
            if (updater.awaitsVersion(address)) attempt { copies.readVersion(omi) }.getOrNull()?.let(updater::versionRead)
        }
        readOutcome()
        suspend fun updates(hasCopied: Boolean) = updater.admits(address, omi, hasCopied) { assets.open(OMI_IMAGE).use { it.readBytes() } }
        // One whose recordings Life can't read has nothing to copy first.
        if (updates(hasCopied = false)) return
        omi.listen()
        OmiLiveSession(
            address = address,
            store = store.pendant,
            outbox = store.outbox,
            alerts = store.pendantAlerts,
            copies = copies,
            stayAwake = { awake.acquire(AWAKE_MILLIS) },
            rest = awake::release,
            upload = { UploadWorker.start(this, now = it) },
            onPress = { press -> pressed(store, press, PressMode.Recording, isLimitless = false) },
            onLiveAudio = { batch -> if (store.pendant.recorder == address) store.onLiveOmiAudio(batch) },
            afterDrain = {
                readOutcome()
                updates(hasCopied = true)
            },
            pauseBetweenDrains = {
                link.whileUp { store.pendant.nextCopy.pause(LinkKeeper.COPY_EVERY_MILLIS, watchedMillis = watchedMillis()) }
            },
        ).serve(omi, settled)
    }

    private suspend fun serveLimitless(store: Store, link: GattLink, address: String, awake: PowerManager.WakeLock, settled: () -> Unit) {
        val limitless = LimitlessLink(link)
        limitless.listen()
        LimitlessCopies(
            address, store.pendant, store.outbox, store.pendantAlerts,
            stayAwake = { awake.acquire(AWAKE_MILLIS) }, rest = awake::release, upload = { UploadWorker.start(this, now = it) },
            pressed = { press, mode -> pressed(store, press, mode, isLimitless = true) }, phoneFree = filesDir::getUsableSpace, watchedMillis = ::watchedMillis,
            onLivePage = { page -> if (store.pendant.recorder == address) store.onLivePendantPage(page) },
            wantedLight = { store.settings.phone.value.wantedLight },
        ).serve(limitless, settled)
    }

    /** Forwards live LED brightness changes from Settings to whichever pendant link is active. */
    private suspend fun keepLight(store: Store) {
        store.settings.phone.map { it.wantedLight }.distinctUntilChanged().collect { level ->
            if (level != null) store.pendant.lightAsked.trySend(level)
        }
    }

    /** Said at once, sent at once, then what he said before it is copied as it lands on the pendant. Never waits: Android's own
     * thread may call it. On Limitless, skip the 0 ms copy look so the numbered status probe at the press is undisturbed,
     * while keeping all later follow-ups. */
    private fun pressed(store: Store, press: ButtonReport, mode: PressMode, isLimitless: Boolean) {
        store.onButton(press.copy(elapsedMs = android.os.SystemClock.elapsedRealtime()), mode) {
            val looks = if (isLimitless) LIMITLESS_PRESS_LOOKS else PRESS_LOOKS
            wakeLock().acquire(looks.sum() + PRESS_REST_MILLIS)
            if (mode != PressMode.Paused) scope.launch {
                for (wait in looks) {
                    delay(wait)
                    store.pendant.nextCopy.ask()
                }
            }
        }
    }

    /** What he looks at stays current, less often in battery saver. */
    private fun watchedMillis() =
        if (getSystemService(PowerManager::class.java).isPowerSaveMode) WATCHED_SAVER_MILLIS else WATCHED_MILLIS

    /** Reads his thread every few minutes, beside Google's push: a push may be lost, or this phone may have no Play services, and only
     * this hears a computer gone silent, told once (`ReachStore`). Unreachable or unpaired, the next turn looks again. */
    private suspend fun keepTelling(store: Store) {
        val awake = wakeLock()
        while (true) {
            var next = LinkKeeper.COPY_EVERY_MILLIS
            store.api()?.let { api ->
                awake.acquire(AWAKE_MILLIS)
                val read = store.tellNews(api)
                val isInDoubt = store.reach.heard(api.pairingId, read.exceptionOrNull(), store.network.isThere, System.currentTimeMillis())
                if (isInDoubt) next = ComputerReach.DOWN_AFTER_MILLIS
                awake.release()
            }
            delay(next)
        }
    }

    /** Sends capture-health heartbeats every 6 h, on zone change, or on pendant link/storage/write transitions (C155). */
    private suspend fun keepHeartbeat(store: Store) {
        scope.launch {
            store.pendant.status
                .map { Triple(it.link, it.failure, (it.phoneFree ?: Long.MAX_VALUE) < HeartbeatSchedule.PHONE_LOW_BYTES) }
                .distinctUntilChanged()
                .collect { store.maybeSendHeartbeat() }
        }
        while (true) {
            store.maybeSendHeartbeat()
            delay(HeartbeatSchedule.PERIOD_MILLIS)
        }
    }

    /** Not reference-counted: released once is released, held or past its time. */
    private fun wakeLock() = getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "life:pendant").apply { setReferenceCounted(false) }

    private fun notification(text: String, forPendant: Boolean): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("sync", "Sync", NotificationManager.IMPORTANCE_LOW))
        val tap = if (forPendant) pendantPage(this) else PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, "sync")
            .setSmallIcon(R.drawable.ic_mark)
            .setContentTitle("Life")
            .setContentText(text)
            .setContentIntent(tap)
            .setOngoing(true)
            .build()
    }

    companion object {
        private val linkLock = Mutex()
        private const val AWAKE_MILLIS = 60_000L

        /** Asked for again each second of an update. */
        private const val UPDATE_AWAKE_MILLIS = 5_000L
        private const val OMI_IMAGE = "omi-cv1-3.0.26.bin"

        /** The iPhone's looks after a press, and one more: the server hears a recording up to 3 s before its newest
         * audio (`MARGIN_MS` in `apps/voice-server/src/thin-phone/page-processing.ts`). */
        private val PRESS_LOOKS = listOf(0L, 1_800L, 1_600L, 2_600L)
        private val LIMITLESS_PRESS_LOOKS = listOf(1_800L, 1_600L, 2_600L)

        /** For the last look's copy to begin: it keeps the phone awake itself. */
        private const val PRESS_REST_MILLIS = 4_000L
        private const val WATCHED_MILLIS = 10_000L
        private const val WATCHED_SAVER_MILLIS = 30_000L

        /** The one way in, from the app, a restart, an update or the pendant coming in range: only while the owner left sync on and
         * Nearby devices is still granted. Started twice, it goes on as it was. */
        fun start(context: Context) {
            if (!mayRun(context)) return
            try {
                context.startForegroundService(Intent(context, SyncService::class.java))
            } catch (_: ForegroundServiceStartNotAllowedException) {
                // Out of the background without an exemption: opening the app starts it.
            }
        }

        /** He asks: the copy due next comes now, and what waits goes up. */
        fun syncNow(context: Context) {
            start(context)
            Store.of(context).pendant.nextCopy.ask()
            UploadWorker.start(context, now = true)
        }

        fun maySyncPendant(context: Context) =
            context.hasBluetoothLe() &&
                mayRun(Store.of(context).pendant.isSyncOn) { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

        fun mayLocateInService(context: Context) =
            context.mayLocate() && Store.of(context).locationSwitch.isEnabled.value

        fun mayRun(context: Context) = maySyncPendant(context) || mayLocateInService(context)

        internal fun mayRun(isSyncOn: Boolean, isGranted: (String) -> Boolean) =
            isSyncOn && isGranted(Manifest.permission.BLUETOOTH_SCAN) && isGranted(Manifest.permission.BLUETOOTH_CONNECT)
    }
}

/** This phone forgets its pendant: clears lastKnown, sends an immediate heartbeat so the server exits Paired, stops the
 * pendant job (and SyncService if no location job remains), and still uploads what the phone holds. */
fun forgetPendant(context: Context, store: Store) {
    val wasSyncOn = store.pendant.isSyncOn
    store.pendant.uploadAfterForget = wasSyncOn
    store.pendant.recorder = null
    store.pendant.setSync(false, owed = false)
    store.omiUpdater.forget()
    store.pendantAlerts.forget()
    store.reportedPendant.forgetLocalConnection()
    PendantPresence.forget(context)
    PendantWidget.setEnabled(context, false)
    PendantRecordingTile.setEnabled(context, false)
    Shortcuts.offer(context)
    store.scope.launch { store.sendForgetHeartbeat() }
    if (SyncService.mayLocateInService(context)) {
        SyncService.start(context)
    } else {
        context.stopService(Intent(context, SyncService::class.java))
    }
    // What waited for its next recording goes now only if sync was on when he forgot it.
    if (wasSyncOn) UploadWorker.start(context, now = true)
}

/** Whether the phone couldn't store what came, whatever the pendant did. */
internal fun LinkState.isPhones() = this is LinkState.Failed && (cause is IOException || cause is PhoneFull)

/**
 * A failed step, for the screen. A timeout inside it (itself a `CancellationException`) is a failure; the caller being
 * stopped is not: it stops.
 */
internal suspend inline fun <T> attempt(block: () -> T): Result<T> =
    runCatching(block).onFailure { if (it is CancellationException) currentCoroutineContext().ensureActive() }
