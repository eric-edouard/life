package com.ericedouard.life.pendant

import com.ericedouard.life.connector.attempt

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.withTimeout

/** An Omi over one link: its ring, its clock, live audio/button streams, and what it says of itself (null when it doesn't). */
interface OmiDevice : OmiRing {
    /** The ring writes nothing until the clock is set, and a reset forgets it: set before every copy. */
    suspend fun setClock(unixMillis: Long)

    suspend fun battery(): OmiBattery?

    suspend fun firmware(): String?

    suspend fun model(): String?

    /** Subscribes to live audio (`OmiGatt.audioData`). Throws on subscribe failure. */
    suspend fun startLiveAudio(onPacket: (ByteArray) -> Unit) {}

    /** Best-effort unsubscribe from live audio (`OmiGatt.audioData`). */
    suspend fun stopLiveAudio() {}

    /** Subscribes to button single-tap events (`OmiGatt.button`). Optional on Omis without a button. */
    suspend fun startButtonTaps(onTap: () -> Unit) {}

    /** Sets the Omi LED dim ratio (0..100). Returns false if unsupported or refused, never failing the link. */
    suspend fun setLightBrightness(level: Int): Boolean = false

    /** Reads the next notification without a timeout (for connection-scoped demux readers). */
    suspend fun nextUntimed(): OmiNotification = next()
}

/** One Omi's copies: its recordings stored and on their way first, then what it says of itself. */
class OmiCopies(
    private val address: String,
    private val store: PendantStore,
    private val outbox: Outbox,
    private val alerts: PendantAlerts,
    /** Keeps the phone awake a minute more. */
    private val stayAwake: () -> Unit,
    /** Sends what waits; `isNew`: a copy just brought some. */
    private val upload: (isNew: Boolean) -> Unit,
    private val phoneFree: () -> Long,
    private val now: () -> Long = System::currentTimeMillis,
    private val wantedLight: () -> Int? = { null },
) {
    /** Copies all the ring holds. False when the Omi must be let go of to go on recording. */
    suspend fun copy(omi: OmiDevice, settled: () -> Unit): Boolean = copyResult(omi, settled).recordsWhileHeld

    /** Copies all the ring holds and returns full drain outcome (including `caughtUp` and `info`) for [OmiLiveSession]. */
    suspend fun copyResult(
        omi: OmiDevice,
        settled: () -> Unit,
        onInfo: suspend (OmiRingInfo) -> Unit = {},
        onLiveMark: (OmiNotification.LiveMark) -> Unit = {},
    ): RingDrain.Drained {
        stayAwake()
        omi.setClock(now())
        var ready = 0
        var free: Double? = null
        var hasAnswered = false
        val drain = RingDrain(
            ring = omi,
            omi = address,
            store = store,
            outbox = outbox,
            onInfo = onInfo,
            onLiveMark = onLiveMark,
        ) { left, capacity ->
            // The first is only what it says of its ring: each after it is a window stored and freed.
            if (hasAnswered) alerts.copied() else alerts.answered(left)
            hasAnswered = true
            if (capacity > 0) free = 1 - left.toDouble() / capacity
            // A minute at a time: a copy that stalls lets the phone sleep.
            stayAwake()
            store.change { it.copying(left, now()).copy(queued = outbox.count, omi = it.omi.copy(storageFree = free)) }
            val files = outbox.files().size
            if (files > ready) upload(false)
            ready = files
        }
        val drained = try {
            drain.run()
        } catch (e: Exception) {
            // What came before the link dropped is a file of its own: it never waits for the next copy.
            upload(false)
            tellStorage(free)
            currentCoroutineContext().ensureActive()
            // It said nothing of its ring: one too old to have it says so in its version.
            if (!hasAnswered && e !is LinkLost) checkVersion(omi)
            if (e is StorageNotReady) alerts.storageNotReady()
            throw e
        } finally {
            alerts.copyEnded()
        }
        settled()
        if (drained.records > 0) store.lastRecordAt = now()
        store.change { it.copied(now(), drained.records).copy(queued = outbox.count) }
        upload(drained.records > 0)
        // The recordings are on their way: what follows can fail without holding one back.
        alerts.copied()
        alerts.saved(true)
        tellStorage(free)
        readFacts(omi)
        return drained
    }

    private fun tellStorage(pendantFree: Double?) {
        pendantFree?.let(alerts::pendantStorage)
        val free = phoneFree()
        store.change { it.copy(phoneFree = free) }
        alerts.phoneStorage(free)
    }

    /** Its battery once on each link, then every minute at most, its version once a day. Briefly: an older Omi may drop its audio until it is let go of. */
    private suspend fun readFacts(omi: OmiDevice) {
        val known = store.status.value.omi
        if (!store.status.value.isBatteryReadOnLink || now() - known.batteryAt !in 0..BATTERY_EVERY_MILLIS) {
            attempt { withTimeout(FACT_MILLIS) { omi.battery() } }.getOrNull()?.let {
                store.batteryRead(it, now())
                alerts.battery(it.percent, it.isCharging)
            }
        }
        if (now() - known.firmwareAt !in 0..FIRMWARE_EVERY_MILLIS) attempt { readVersion(omi) }
        applyWantedLight(omi)
    }

    /** Sends wanted LED brightness once when it differs from what this pendant last accepted; never fails audio drain. */
    internal suspend fun applyWantedLight(omi: OmiDevice, level: Int? = wantedLight()) {
        val wanted = level?.coerceIn(0, 100) ?: return
        if (wanted == store.lastLightBrightnessSent) return
        val ok = attempt { withTimeout(FACT_MILLIS) { omi.setLightBrightness(wanted) } }.getOrNull() == true
        if (ok) store.lastLightBrightnessSent = wanted
    }

    private suspend fun checkVersion(omi: OmiDevice) {
        val revision = attempt { readVersion(omi) }.getOrNull()
        if (OmiFirmware.isTooOld(revision)) {
            val offer = OmiUpdate.offerOf(store.status.value.omi.model, revision, store.updatesNotInstalled)
            throw FirmwareTooOld(OmiFirmware.words(revision).orEmpty(), canUpdate = offer == OmiUpdate.Offer.UpdateLosingRecordings)
        }
    }

    /** Its version, on this link; what the page says of it follows. */
    suspend fun readVersion(omi: OmiDevice): String? = withTimeout(FACT_MILLIS) {
        val revision = omi.firmware() ?: return@withTimeout null
        val model = omi.model()
        store.change { it.copy(omi = it.omi.copy(firmware = revision, model = model, firmwareAt = now())) }
        revision
    }

    private companion object {
        const val FACT_MILLIS = 2_000L
        const val BATTERY_EVERY_MILLIS = 60_000L
        const val FIRMWARE_EVERY_MILLIS = 86_400_000L
    }
}

/** A pendant's link kept for good, and what the page and the alerts are told of it. */
fun <L : AutoCloseable> pendantKeeper(
    store: PendantStore, alerts: PendantAlerts,
    open: suspend () -> L, serve: suspend (link: L, settled: () -> Unit) -> Unit,
    /** The phone may sleep again. */
    rest: () -> Unit,
    pause: suspend (Long) -> Unit = { store.nextCopy.pause(it) },
) = LinkKeeper(
    open = { alerts.whileLooking(open) },
    serve = serve,
    report = { state ->
        rest()
        if (state.isPhones()) alerts.saved(false)
        store.change { it.after(state, System.currentTimeMillis()) }
    },
    pause = pause,
)

/** `hold`s the link of the pendant he chose while Bluetooth is on. Bluetooth off, or another one chosen, ends what runs and starts over. */
suspend fun followLink(isBluetoothOn: Flow<Boolean>, store: PendantStore, alerts: PendantAlerts, hold: suspend (omi: String) -> Unit) =
    combine(isBluetoothOn, store.chosen) { isOn, omi -> isOn to omi }.distinctUntilChanged().collectLatest { (isOn, omi) ->
        if (!isOn) {
            alerts.phoneLetGo()
            store.change { it.copy(link = PendantLink.BluetoothOff, apartSince = null, catchUp = null) }
        } else {
            store.change { it.copy(link = PendantLink.Away) }
            if (omi != null) hold(omi)
        }
    }
