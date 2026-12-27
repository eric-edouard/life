package com.ericedouard.life.pendant

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.pendant.OmiUpdate.Refusal
import com.ericedouard.life.settings.phone.PhoneReport
import java.io.File
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import no.nordicsemi.android.mcumgr.dfu.mcuboot.FirmwareUpgradeManager.State
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** One update as the link's loop runs it: what the iPhone's `OmiFirmwareUpdater` guards beside its rules. */
class OmiUpdaterTest {
    private val store = PendantStore(FakePreferences()).apply { recorder = OMI }
    private var clock = 5_000_000L
    private val updater = OmiUpdater(store, { clock }, letsGoMillis = 0)
    private val image = File("../../ios/Life/Pendant/Phone/OmiFirmware/omi-cv1-3.0.26.bin").readBytes()

    private class Device(var revision: String? = "3.0.24", var kind: String? = "Omi CV 1", var charge: OmiBattery? = OmiBattery(80, false)) :
        OmiDevice, OmiRing by FakeOmi() {
        override suspend fun setClock(unixMillis: Long) = Unit
        override suspend fun battery() = charge
        override suspend fun firmware() = revision
        override suspend fun model() = kind
    }

    /** An uploader that says `events`, then nothing. */
    private inner class Upload(private vararg val events: OmiUpdateEvent) : OmiImageUpload {
        var sent: OmiImage? = null
        var isStarted = false
        var isCancelled = false

        fun of(image: OmiImage) = also { sent = image }

        override fun start(tell: (OmiUpdateEvent) -> Unit) {
            isStarted = true
            events.forEach(tell)
        }

        override fun cancel() {
            isCancelled = true
        }
    }

    private val state get() = (updater.step.value as? OmiUpdateStep.Run)?.state

    private suspend fun admits(device: OmiDevice = Device(), hasCopied: Boolean = true, bytes: ByteArray = image) = updater.admits(OMI, device, hasCopied) { bytes }

    private suspend fun started() {
        updater.ask(acceptsLoss = false)
        assertTrue(admits())
    }

    @Test fun nothingStartsUnasked() = runBlocking {
        assertFalse(admits())
        updater.send(OMI) { error("never sent") }
        assertEquals(OmiUpdateStep.None, updater.step.value)
    }

    @Test fun whatIsRememberedNeverStandsInForItsAnswer() = runBlocking {
        store.change { it.copy(omi = OmiFacts(copiedAt = 1, battery = 90, isCharging = true, batteryAt = 1, firmware = "3.0.24", model = "Omi CV 1", firmwareAt = 1)) }
        val silent = listOf(Device(charge = null) to Refusal.BatteryUnread, Device(kind = null) to Refusal.ModelUnread, Device(revision = null) to Refusal.ModelUnread)
        for ((device, why) in silent) {
            updater.ask(acceptsLoss = false)
            assertFalse(admits(device))
            assertEquals(why, (updater.step.value as OmiUpdateStep.Refused).why)
        }
        updater.ask(acceptsLoss = false)
        assertFalse(admits(Device(charge = OmiBattery(29, false))))
        assertEquals("low by now", OmiUpdateStep.Refused(Refusal.BatteryLow, 29), updater.step.value)
    }

    @Test fun itsRecordingsAreCopiedFirstOnThisLink() = runBlocking {
        updater.ask(acceptsLoss = false)
        assertFalse(admits(hasCopied = false))
        assertEquals("still asked", OmiUpdateStep.Checking, updater.step.value)
        assertTrue(admits(hasCopied = true))
        assertEquals(OmiUpdateState.Uploading(0, image.size), state)
    }

    @Test fun oneLifeCantReadStartsWithoutACopyOnHisYes() = runBlocking {
        updater.ask(acceptsLoss = false)
        assertFalse(admits(Device("3.0.19"), hasCopied = false))
        assertEquals(Refusal.LossNotAccepted, (updater.step.value as OmiUpdateStep.Refused).why)
        updater.ask(acceptsLoss = true)
        assertTrue(admits(Device("3.0.19"), hasCopied = false))
    }

    @Test fun onlyTheReleasedBytesReachTheUploader() = runBlocking {
        updater.ask(acceptsLoss = false)
        assertFalse(admits(bytes = image.copyOf().also { it[9] = 1 }))
        assertEquals(Refusal.ImageDamaged, (updater.step.value as OmiUpdateStep.Refused).why)
        updater.send(OMI) { error("never sent") }
        started()
        val upload = Upload(OmiUpdateEvent.UploaderEnded(failed = true))
        updater.send(OMI, upload::of)
        assertTrue(upload.sent!!.bytes.contentEquals(image))
    }

    @Test fun installedOnlyByTheVersionOfTheSameOmiOnALinkAfterIt() = runBlocking {
        started()
        updater.versionRead("3.0.26")
        assertEquals("on the old link", OmiUpdateState.Uploading(0, image.size), state)
        val upload = Upload(OmiUpdateEvent.Sent(image.size, image.size), OmiUpdateEvent.Uploaded, OmiUpdateEvent.UploaderEnded(failed = false))
        updater.send(OMI, upload::of)
        assertTrue(upload.isCancelled)
        assertEquals(OmiUpdateState.Restarting, state)
        assertFalse(updater.awaitsVersion("another"))
        assertTrue(updater.awaitsVersion(OMI))
        updater.versionRead("3.0.26")
        assertEquals(OmiUpdateState.Installed, state)
        assertFalse(updater.awaitsVersion(OMI))
        updater.seen()
        assertEquals("said once", OmiUpdateStep.None, updater.step.value)
    }

    @Test fun oneMoreTryThenItStops() = runBlocking {
        for (tries in 1..2) {
            started()
            updater.send(OMI, Upload(OmiUpdateEvent.Uploaded, OmiUpdateEvent.UploaderEnded(failed = false))::of)
            updater.versionRead("3.0.24")
            assertEquals(OmiUpdateState.NotInstalled("3.0.24"), state)
            assertEquals(tries, store.updatesNotInstalled)
        }
        assertNull(store.updateOffer(store.status.value.omi))
        updater.ask(acceptsLoss = false)
        assertFalse(admits())
        assertEquals(Refusal.NotOffered, (updater.step.value as OmiUpdateStep.Refused).why)
        store.recorder = "another"
        assertEquals("another Omi's own", 0, store.updatesNotInstalled)
    }

    @Test fun neverTwoAtOnce() = runBlocking {
        started()
        updater.ask(acceptsLoss = false)
        assertEquals(OmiUpdateState.Uploading(0, image.size), state)
        assertFalse(admits())
        updater.send(OMI, Upload(OmiUpdateEvent.Uploaded, OmiUpdateEvent.UploaderEnded(failed = false))::of)
        clock += OmiUpdateRun.RESTART_MILLIS
        updater.tick()
        assertEquals(OmiUpdateState.Unreachable, state)
        updater.ask(acceptsLoss = false)
        assertEquals("it may still be installing", OmiUpdateState.Unreachable, state)
    }

    @Test fun whatItSaidHoldsForThatMomentOnly() = runBlocking {
        started()
        assertEquals("no pause before it is sent", 0L, updater.waitMillis)
        clock += 10_000
        updater.send(OMI) { error("never sent") }
        assertEquals(OmiUpdateState.UploadFailed(timedOut = false), state)
        started()
        updater.send("another") { error("never sent") }
        assertEquals(OmiUpdateState.UploadFailed(timedOut = false), state)
    }

    /** Out of time, or its loop stopped: the uploader never goes on by itself. */
    @Test fun theUploaderIsCancelledHoweverItEnds() = runBlocking {
        started()
        val silent = Upload()
        val sending = launch { updater.send(OMI, silent::of) }
        while (!silent.isStarted) yield()
        clock += OmiUpdateRun.STALL_MILLIS
        updater.tick()
        withTimeout(5_000) { sending.join() }
        assertTrue(silent.isCancelled)
        assertEquals(OmiUpdateState.UploadFailed(timedOut = true), state)

        started()
        val stopped = Upload(OmiUpdateEvent.Uploaded)
        val loop = launch { updater.send(OMI, stopped::of) }
        updater.step.first { it == OmiUpdateStep.Run(OmiUpdateState.Restarting) }
        loop.cancelAndJoin()
        assertTrue(stopped.isCancelled)
        assertTrue("it may be installing: a new link tells", updater.awaitsVersion(OMI))
    }

    @Test fun anOmiThatDoesNotAnswerIsSaidAfterAMinute() = runBlocking {
        updater.ask(acceptsLoss = false)
        clock += OmiUpdater.ASK_MILLIS - 1
        updater.tick()
        assertEquals(OmiUpdateStep.Checking, updater.step.value)
        clock++
        updater.tick()
        assertEquals(OmiUpdateStep.Refused(Refusal.NotReached, null), updater.step.value)
        assertFalse("too late", admits())
    }

    @Test fun aServiceThatStopsLeavesNothingRunning() = runBlocking {
        started()
        updater.stopped()
        assertFalse(updater.step.value.isRunning)
        updater.send(OMI) { error("never sent") }
        updater.ask(acceptsLoss = false)
        updater.stopped()
        assertEquals(OmiUpdateStep.Refused(Refusal.NotReached, null), updater.step.value)
    }

    @Test fun timeIsKeptOnlyWhileSomethingRuns() = runBlocking {
        var awake = 0
        val time = launch { updater.keepTime { awake++ } }
        yield()
        assertEquals(0, awake)
        updater.ask(acceptsLoss = false)
        withTimeout(5_000) { while (awake == 0) yield() }
        time.cancelAndJoin()
    }

    /** Told before the step begins, so a failure in it never reads as "not told to install". */
    @Test fun fromTheStepAfterTheUploadOnItMayBeInstalling() {
        val told = mutableListOf<OmiUpdateEvent>()
        val relay = McuMgrUpload.Relay(told::add)
        relay.onStateChanged(State.VALIDATE, State.UPLOAD)
        assertEquals(emptyList<OmiUpdateEvent>(), told)
        relay.onStateChanged(State.UPLOAD, State.CONFIRM)
        relay.onStateChanged(State.CONFIRM, State.RESET)
        relay.onUpgradeCompleted()
        assertEquals(listOf(OmiUpdateEvent.Uploaded, OmiUpdateEvent.Uploaded, OmiUpdateEvent.UploaderEnded(failed = false)), told)
    }

    @Test fun itsWordsClaimNoMoreThanWasSeen() {
        fun words(state: OmiUpdateState, offer: OmiUpdate.Offer? = OmiUpdate.Offer.Update) =
            OmiUpdateWords.of(OmiUpdateStep.Run(state), offer, "3.0.24", isBehind = false)
        for (state in listOf(OmiUpdateState.NotInstalled("3.0.24"), OmiUpdateState.UploadFailed(false), OmiUpdateState.UploadFailed(true))) {
            val said = words(state)!!.lines.joinToString()
            for (claim in listOf("restarted", "unchanged", "nothing changed", "as before")) assertFalse(said, claim in said)
        }
        assertNull("no third try", words(OmiUpdateState.NotInstalled("3.0.24"), offer = null)!!.action)
        assertNull("its version needs none any more", words(OmiUpdateState.UploadFailed(false), offer = null))
        val behind = OmiUpdateWords.of(OmiUpdateStep.None, OmiUpdate.Offer.Update, "3.0.24", isBehind = true)!!
        assertNull(behind.action)
        val losing = OmiUpdateWords.of(OmiUpdateStep.None, OmiUpdate.Offer.UpdateLosingRecordings, "3.0.19", isBehind = false)!!
        assertTrue("is lost" in losing.lines.last())
    }

    @Test fun reportsFirmwareUpdateStartSuccessAndFailureCategories() = runBlocking {
        val reports = mutableListOf<PhoneReport>()
        val reported = OmiUpdater(store, { clock }, letsGoMillis = 0, report = reports::add)

        // Start -> succeed
        reported.ask(acceptsLoss = false)
        assertTrue(reported.admits(OMI, Device("v3.0.24-beta"), hasCopied = true) { image })
        reported.send(OMI) { Upload(OmiUpdateEvent.Uploaded, OmiUpdateEvent.UploaderEnded(failed = false)) }
        clock += 12_000L
        reported.versionRead("3.0.26")
        assertEquals(2, reports.size)
        assertEquals("pendant_firmware_update", reports[0].event)
        assertEquals("started", reports[0].state)
        assertEquals("3.0.24", reports[0].from)
        assertEquals("3.0.26", reports[0].to)
        assertNull(reports[0].reason)
        assertEquals("succeeded", reports[1].state)
        assertEquals(12, reports[1].seconds)
        assertNull(reports[1].reason)

        // Upload failure
        reports.clear()
        reported.ask(acceptsLoss = false)
        assertTrue(reported.admits(OMI, Device("3.0.24"), hasCopied = true) { image })
        reported.send(OMI) { Upload(OmiUpdateEvent.UploaderEnded(failed = true)) }
        assertEquals(listOf("started" to null, "failed" to "upload_failed"), reports.map { it.state to it.reason })

        // Not installed on old version read-back
        reports.clear()
        reported.ask(acceptsLoss = false)
        assertTrue(reported.admits(OMI, Device("3.0.24"), hasCopied = true) { image })
        reported.send(OMI) { Upload(OmiUpdateEvent.Uploaded, OmiUpdateEvent.UploaderEnded(failed = false)) }
        clock += 20_000L
        reported.versionRead("3.0.24")
        assertEquals(listOf("started" to null, "failed" to "not_installed"), reports.map { it.state to it.reason })

        // Upload stall emits timed_out
        reports.clear()
        reported.ask(acceptsLoss = false)
        assertTrue(reported.admits(OMI, Device("3.0.24"), hasCopied = true) { image })
        clock += OmiUpdateRun.STALL_MILLIS
        reported.tick()
        assertEquals(listOf("started" to null, "failed" to "timed_out"), reports.map { it.state to it.reason })

        // Unreachable -> NotInstalled does not double-report; Unreachable -> Installed still reports succeeded.
        reports.clear()
        reported.ask(acceptsLoss = false)
        assertTrue(reported.admits(OMI, Device("3.0.24"), hasCopied = true) { image })
        reported.send(OMI) { Upload(OmiUpdateEvent.Uploaded, OmiUpdateEvent.UploaderEnded(failed = false)) }
        clock += OmiUpdateRun.RESTART_MILLIS
        reported.tick()
        assertEquals(listOf("started" to null, "failed" to "no_reconnect"), reports.map { it.state to it.reason })
        reported.versionRead("3.0.24")
        assertEquals(2, reports.size)

        store.updatesNotInstalled = 0
        reports.clear()
        reported.ask(acceptsLoss = false)
        assertTrue(reported.admits(OMI, Device("3.0.24"), hasCopied = true) { image })
        reported.send(OMI) { Upload(OmiUpdateEvent.Uploaded, OmiUpdateEvent.UploaderEnded(failed = false)) }
        clock += OmiUpdateRun.RESTART_MILLIS
        reported.tick()
        reported.versionRead("3.0.26")
        assertEquals(listOf("started" to null, "failed" to "no_reconnect", "succeeded" to null), reports.map { it.state to it.reason })

        // forget() clears step, awaitsVersion, and fromVersion.
        reports.clear()
        reported.ask(acceptsLoss = false)
        assertTrue(reported.admits(OMI, Device("3.0.24"), hasCopied = true) { image })
        reported.send(OMI) { Upload(OmiUpdateEvent.Uploaded, OmiUpdateEvent.UploaderEnded(failed = false)) }
        assertTrue(reported.awaitsVersion(OMI))
        reported.forget()
        assertEquals(OmiUpdateStep.None, reported.step.value)
        assertFalse(reported.awaitsVersion(OMI))
        reports.clear()
        reported.versionRead("3.0.26")
        assertTrue(reports.isEmpty())
    }

    private companion object {
        const val OMI = "C0:00:00:00:00:01"
    }
}
