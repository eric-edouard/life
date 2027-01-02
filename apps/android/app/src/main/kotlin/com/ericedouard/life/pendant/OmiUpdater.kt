package com.ericedouard.life.pendant

import com.ericedouard.life.connector.attempt

import android.os.SystemClock
import com.ericedouard.life.pendant.OmiUpdate.Refusal
import com.ericedouard.life.connector.PhoneReport
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout

/** An update on the page, from his tap on. */
sealed interface OmiUpdateStep {
    /** None asked for. */
    data object None : OmiUpdateStep

    /** He tapped: what it recorded is copied first, and it says how it is. */
    data object Checking : OmiUpdateStep
    data class Refused(val why: Refusal, val battery: Int?) : OmiUpdateStep
    data class Run(val state: OmiUpdateState) : OmiUpdateStep

    /** From the first byte to an end: nothing else is his to do meanwhile. */
    val isRunning get() = this is Run && (state is OmiUpdateState.Uploading || state == OmiUpdateState.Restarting)
}

/** One sending of the image to one Omi, on a link of its own. */
interface OmiImageUpload {
    /** `tell` hears of it from any thread, `UploaderEnded` last. */
    fun start(tell: (OmiUpdateEvent) -> Unit)

    /** Stops it and lets go of its link. */
    fun cancel()
}

/**
 * The one update that may run. The loop that owns the Omi's link (`SyncService.keepLink`) takes each step of it: it copies,
 * asks the Omi how it is, lets go, has the image sent, connects again and reads the version. So sync is held and no two
 * updates run, without a lock, and that version is always one of the same Omi, on a link newer than the update.
 */
class OmiUpdater(
    private val store: PendantStore,
    private val now: () -> Long = SystemClock::elapsedRealtime,
    /** Life's own link goes first, as in Omi's app (`prepareDFU`). */
    private val letsGoMillis: Long = 2_000,
    /** Optional developer-reporting hook (`POST /reporting/phone`, gated by `reporting.analytics` in caller). */
    private val report: (PhoneReport) -> Unit = {},
) {
    val step = MutableStateFlow<OmiUpdateStep>(OmiUpdateStep.None)

    private class Ask(val omi: String, val acceptsLoss: Boolean, val at: Long)

    private var ask: Ask? = null
    private var run: OmiUpdateRun? = null

    /** The Omi `run` updates, when it began, and the version it reported before starting. */
    private var omi: String? = null
    private var begunAt = 0L
    private var fromVersion: String? = null

    /** Admitted, until its sending begins. */
    private var image: OmiImage? = null

    /** His tap. `acceptsLoss`: he was told what is lost, and said yes. */
    @Synchronized fun ask(acceptsLoss: Boolean) {
        val chosen = store.recorder ?: return
        // One that hasn't come back may still be installing.
        if (ask != null || step.value.isRunning || run?.state == OmiUpdateState.Unreachable) return
        run = null
        ask = Ask(chosen, acceptsLoss, now())
        step.value = OmiUpdateStep.Checking
        store.nextCopy.ask()
    }

    /** How soon the loop goes on for an update; null: as without one. */
    @get:Synchronized val waitMillis: Long? get() = if (image != null) 0 else if (ask != null) ASKED_AGAIN_MILLIS else null

    /**
     * Whether the update he asked for starts now: `device` is asked everything on this link, and nothing remembered stands in.
     * True: let go of the Omi, for `send`. `hasCopied`: a whole copy ended on this link.
     */
    suspend fun admits(address: String, device: OmiDevice, hasCopied: Boolean, load: () -> ByteArray): Boolean {
        val asked = synchronized(this) { ask?.takeIf { it.omi == address } } ?: return false
        val battery = fact(device::battery)
        val at = OmiUpdate.AtTap(
            fact(device::model), fact(device::firmware), battery?.percent, battery?.isCharging, hasCopied, asked.acceptsLoss, store.updatesNotInstalled,
        )
        // The page offers by what it said last.
        if (at.revision != null && at.model != null) store.change { it.copy(omi = it.omi.copy(firmware = at.revision, model = at.model)) }
        val refusal = OmiUpdate.refusal(at)
        // The copy comes, then it is asked again.
        if (refusal == Refusal.NotCopied) return false
        val released = if (refusal == null) attempt(load).getOrNull()?.let { OmiImage.of(it) } else null
        return settle(asked, refusal, battery?.percent, at.revision, released)
    }

    @Synchronized private fun settle(asked: Ask, refusal: Refusal?, battery: Int?, revision: String?, released: OmiImage?): Boolean {
        // It ran out of time meanwhile.
        if (ask !== asked) return false
        ask = null
        if (released == null) {
            step.value = OmiUpdateStep.Refused(refusal ?: Refusal.ImageDamaged, battery)
            return false
        }
        omi = asked.omi
        begunAt = now()
        fromVersion = revision
        image = released
        become(OmiUpdateRun(released.bytes.size))
        emitReport("started", seconds = 0.0, reason = null)
        // Whatever becomes of this process, the next link reads the version again.
        store.change { it.copy(omi = it.omi.copy(firmwareAt = 0)) }
        return true
    }

    /** Sends the admitted image to `address`, whose link is let go of. Returns once the uploader is off its own link. */
    suspend fun send(address: String, uploader: (OmiImage) -> OmiImageUpload) {
        val admitted = take(address) ?: return
        var upload: OmiImageUpload? = null
        try {
            attempt {
                delay(letsGoMillis)
                val sending = uploader(admitted).also { upload = it }
                val ended = CompletableDeferred<Unit>()
                sending.start {
                    on(it)
                    if (it is OmiUpdateEvent.UploaderEnded) ended.complete(Unit)
                }
                coroutineScope {
                    // Out of time ends it too.
                    val over = launch {
                        step.first { !it.isRunning }
                        ended.complete(Unit)
                    }
                    ended.await()
                    over.cancel()
                }
            }
        } finally {
            upload?.cancel()
            // Unless it said so itself.
            on(OmiUpdateEvent.UploaderEnded(failed = true))
        }
    }

    @Synchronized private fun take(address: String): OmiImage? {
        val admitted = image ?: return null
        image = null
        // What the Omi said holds for that moment only: a loop that was stopped in between doesn't go on with it.
        if (omi == address && run?.isRunning == true && now() - begunAt < STILL_SO_MILLIS) return admitted
        become(run?.after(OmiUpdateEvent.UploaderEnded(failed = true), now() - begunAt))
        return null
    }

    /** Whether the version of `address`, on a link opened from now on, says how the update ended. */
    @Synchronized fun awaitsVersion(address: String) = omi == address && run?.awaitsVersion == true

    fun versionRead(revision: String) = on(OmiUpdateEvent.RevisionRead(revision))

    @Synchronized private fun on(event: OmiUpdateEvent) = become(run?.after(event, now() - begunAt))

    @Synchronized private fun become(next: OmiUpdateRun?) {
        val before = run
        if (next == null || next == before) return
        run = next
        if (next.state != before?.state) {
            val elapsedSeconds = (now() - begunAt).coerceAtLeast(0L) / 1_000.0
            when (val state = next.state) {
                is OmiUpdateState.NotInstalled -> {
                    store.updatesNotInstalled++
                    // Unreachable already emitted failed/no_reconnect; don't double-report if it later answers old firmware.
                    if (before?.isRunning == true) emitReport("failed", elapsedSeconds, reason = "not_installed")
                }
                OmiUpdateState.Installed -> {
                    store.updatesNotInstalled = 0
                    emitReport("succeeded", elapsedSeconds, reason = null)
                }
                is OmiUpdateState.UploadFailed ->
                    emitReport("failed", elapsedSeconds, reason = if (state.timedOut) "timed_out" else "upload_failed")
                OmiUpdateState.Unreachable ->
                    emitReport("failed", elapsedSeconds, reason = "no_reconnect")
                is OmiUpdateState.Uploading, OmiUpdateState.Restarting -> Unit
            }
        }
        step.value = OmiUpdateStep.Run(next.state)
    }

    private fun emitReport(state: String, seconds: Double, reason: String?) {
        val from = fromVersion ?: return
        val to = "${OmiImage.VERSION.major}.${OmiImage.VERSION.minor}.${OmiImage.VERSION.patch}"
        PhoneReport.firmwareUpdate(state = state, from = from, to = to, seconds = seconds, reason = reason)?.let(report)
    }

    /** Bounds every wait, and keeps the phone awake for it (`stayAwake`: a few seconds more). */
    suspend fun keepTime(stayAwake: () -> Unit) =
        step.map { it.isRunning || it == OmiUpdateStep.Checking }.distinctUntilChanged().collectLatest { isBusy ->
            while (isBusy) {
                stayAwake()
                tick()
                delay(1_000)
            }
        }

    @Synchronized internal fun tick() {
        if (ask?.let { now() - it.at >= ASK_MILLIS } == true) giveUpAsking()
        become(run?.at(now() - begunAt))
    }

    /** The service stopped, and nothing keeps time any more: what ran ends as out of time. */
    @Synchronized fun stopped() {
        if (ask != null) giveUpAsking()
        image = null
        become(run?.at(Long.MAX_VALUE))
    }

    private fun giveUpAsking() {
        ask = null
        step.value = OmiUpdateStep.Refused(Refusal.NotReached, battery = null)
    }

    /** He left the page: an end he has seen is no longer said. */
    @Synchronized fun seen() {
        val shown = step.value
        if (shown is OmiUpdateStep.Refused || shown == OmiUpdateStep.Run(OmiUpdateState.Installed)) step.value = OmiUpdateStep.None
    }

    /** This phone forgets its pendant. */
    @Synchronized fun forget() {
        ask = null
        run = null
        image = null
        omi = null
        fromVersion = null
        step.value = OmiUpdateStep.None
    }

    /** Null when it doesn't say in time. A lost link is no answer: the next one is asked. */
    private suspend fun <T> fact(read: suspend () -> T?): T? = try {
        withTimeout(FACT_MILLIS) { read() }
    } catch (_: TimeoutCancellationException) {
        null
    }

    companion object {
        /** From his tap to the Omi's answers, a routine copy included. */
        const val ASK_MILLIS = 60_000L
        private const val ASKED_AGAIN_MILLIS = 2_000L
        private const val FACT_MILLIS = 2_000L

        private const val STILL_SO_MILLIS = 5_000L
    }
}
