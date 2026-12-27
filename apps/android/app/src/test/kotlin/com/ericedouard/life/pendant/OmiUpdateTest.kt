package com.ericedouard.life.pendant

import com.ericedouard.life.pendant.OmiUpdate.Offer
import com.ericedouard.life.pendant.OmiUpdate.Refusal
import com.ericedouard.life.pendant.OmiUpdateEvent.RevisionRead
import com.ericedouard.life.pendant.OmiUpdateEvent.Sent
import com.ericedouard.life.pendant.OmiUpdateEvent.Uploaded
import com.ericedouard.life.pendant.OmiUpdateEvent.UploaderEnded
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `OmiFirmwareUpdateTests`, and what lets an update start here. */
class OmiUpdateTest {
    private fun offer(revision: String?, model: String? = "Omi CV 1") = OmiUpdate.offerOf(model, revision)

    @Test fun eachVersionIsOfferedWhatIsSafeOnIt() {
        for (it in listOf("3.0.22", "3.0.24", "3.0.25")) assertEquals(it, Offer.Update, offer(it))
        for (it in listOf("3.0.6", "3.0.8", "v3.0.15", "3.0.19", "3.0.19\u0000")) assertEquals(it, Offer.UpdateLosingRecordings, offer(it))
        for (it in listOf("3.0.2", "3.0.5")) assertEquals(it, Offer.Unsupported, offer(it))
        for (it in listOf("3.0.20", "3.0.21", "3.0.21-beta", "3.0.26", "3.0.27", "3.1", "", "unknown", null)) assertNull(it, offer(it))
    }

    @Test fun aCv1ByItsModelOrA3xRevisionWithNoModel() {
        assertNull(offer("3.0.24", "Omi DevKit 2"))
        assertNull(offer("3.0.5", "OMI Glass"))
        assertNull(offer("2.0.10", null))
        assertEquals(Offer.Update, offer("3.0.24", null))
        assertEquals(Offer.Update, offer("3.0.24", ""))
        assertEquals(Offer.Update, offer("3.0.24", " Omi CV 1\n"))
    }

    private val ready = OmiUpdate.AtTap("Omi CV 1", "3.0.24", battery = 30, isCharging = false, hasCopied = true, acceptsLoss = false)

    @Test fun startsOnlyOnAnOmiThatSaidWhatItIs() {
        assertNull(OmiUpdate.refusal(ready))
        for (it in listOf(ready.copy(model = null), ready.copy(model = " "), ready.copy(revision = null), ready.copy(revision = "?")))
            assertEquals("$it", Refusal.ModelUnread, OmiUpdate.refusal(it))
        for (it in listOf(ready.copy(model = "Omi DevKit 2"), ready.copy(revision = "3.0.21"), ready.copy(revision = "3.0.5"), ready.copy(revision = "3.0.26")))
            assertEquals("$it", Refusal.NotOffered, OmiUpdate.refusal(it))
    }

    @Test fun startsOnlyWithTheBatteryToFinish() {
        assertEquals(Refusal.BatteryLow, OmiUpdate.refusal(ready.copy(battery = 29)))
        assertEquals(Refusal.BatteryUnread, OmiUpdate.refusal(ready.copy(battery = null)))
        assertEquals(Refusal.BatteryUnread, OmiUpdate.refusal(ready.copy(battery = null, isCharging = null)))
        assertNull(OmiUpdate.refusal(ready.copy(battery = 5, isCharging = true)))
    }

    @Test fun startsOnlyOnceAWholeCopyEndedOnThisLink() {
        assertEquals(Refusal.NotCopied, OmiUpdate.refusal(ready.copy(hasCopied = false, isCharging = true)))
        assertEquals("his yes is for an Omi Life can’t read", Refusal.NotCopied, OmiUpdate.refusal(ready.copy(hasCopied = false, acceptsLoss = true)))
    }

    @Test fun oneMoreTryThenNone() {
        for (tries in 0..1) assertNull(OmiUpdate.refusal(ready.copy(notInstalled = tries)))
        assertEquals(Refusal.NotOffered, OmiUpdate.refusal(ready.copy(notInstalled = 2)))
        assertNull("it syncs as it is", OmiUpdate.offerOf("Omi CV 1", "3.0.24", notInstalled = 2))
        assertEquals("Life can’t read it", Offer.Unsupported, OmiUpdate.offerOf("Omi CV 1", "3.0.19", notInstalled = 2))
    }

    @Test fun anOmiLifeCantReadStartsOnlyWithHisYesToTheLoss() {
        val old = ready.copy(revision = "3.0.19", hasCopied = false)
        assertEquals(Refusal.LossNotAccepted, OmiUpdate.refusal(old.copy(isCharging = true)))
        assertNull(OmiUpdate.refusal(old.copy(acceptsLoss = true)))
        assertEquals(Refusal.BatteryLow, OmiUpdate.refusal(old.copy(acceptsLoss = true, battery = 29)))
    }

    @Test fun onlyTheReleasedImageIsSent() {
        val bytes = File("../../ios/Life/Pendant/Phone/OmiFirmware/omi-cv1-3.0.26.bin").readBytes()
        assertTrue(OmiImage.of(bytes)!!.bytes.contentEquals(bytes))
        assertNull("cut short", OmiImage.of(bytes.copyOf(bytes.size - 1)))
        assertNull("one bit off", OmiImage.of(bytes.copyOf().also { it[bytes.size / 2] = (it[bytes.size / 2].toInt() xor 1).toByte() }))
        // MCUboot's header: its magic, and at 20 the version it was signed as, which the Omi says once it runs it.
        val header = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(0x96f3b83d.toInt(), header.getInt(0))
        assertEquals(OmiImage.VERSION, OmiFirmware.Version(header.get(20).toInt(), header.get(21).toInt(), header.getShort(22).toInt()))
    }

    /** Each event with the second it came at. */
    private fun run(vararg events: Pair<Int, OmiUpdateEvent>) =
        events.fold(OmiUpdateRun(total = 1000)) { run, (second, event) -> run.after(event, second * 1000L) }

    @Test fun isInstalledOnlyWhenItsVersionReadsNew() {
        assertEquals(OmiUpdateState.Uploading(400, 1000), run(10 to Sent(400, 1000), 11 to Sent(300, 1000)).state)
        val old = run(20 to Sent(1000, 1000), 21 to Uploaded, 22 to RevisionRead("3.0.19"))
        assertEquals("a read before the uploader ended is the old link’s", OmiUpdateState.Restarting, old.state)
        val ended = old.after(UploaderEnded(failed = false), 40_000)
        assertEquals("the uploader’s word is no proof", OmiUpdateState.Restarting, ended.state)
        assertEquals("neither is a version nobody can read", OmiUpdateState.Restarting, ended.after(RevisionRead("?"), 45_000).state)
        assertEquals(OmiUpdateState.Installed, ended.after(RevisionRead("3.0.26"), 50_000).state)
    }

    @Test fun aRestartOnTheOldVersionIsNotInstalled() {
        val run = run(20 to Uploaded, 30 to UploaderEnded(failed = false), 40 to RevisionRead("3.0.19"))
        assertEquals(OmiUpdateState.NotInstalled("3.0.19"), run.state)
        assertFalse(run.isRunning)
    }

    @Test fun aFailedUploaderAfterTheUploadStillWaitsForTheVersion() {
        val run = run(20 to Uploaded, 30 to UploaderEnded(failed = true))
        assertEquals(OmiUpdateState.Restarting, run.state)
        assertEquals(OmiUpdateState.Installed, run.after(RevisionRead("3.0.26"), 40_000).state)
    }

    @Test fun aFailureDuringTheUploadIsAnEnd() {
        val run = run(5 to Sent(200, 1000), 6 to UploaderEnded(failed = true))
        assertEquals(OmiUpdateState.UploadFailed(timedOut = false), run.state)
        for (it in listOf(RevisionRead("3.0.26"), Uploaded, Sent(900, 1000), UploaderEnded(failed = false))) assertEquals(run, run.after(it, 7_000))
        assertEquals(run, run.at(900_000))
    }

    @Test fun anUploadThatStallsOrDragsOnTimesOut() {
        val stalled = run(10 to Sent(100, 1000))
        assertTrue(stalled.at(69_999).isRunning)
        assertEquals(OmiUpdateState.UploadFailed(timedOut = true), stalled.at(70_000).state)
        val slow = (30..270 step 30).fold(OmiUpdateRun(total = 1000)) { run, it -> run.after(Sent(it, 1000), it * 1000L).at(it * 1000L) }
        assertTrue(slow.isRunning)
        assertEquals(OmiUpdateState.UploadFailed(timedOut = true), slow.after(Sent(300, 1000), 299_000).at(300_000).state)
    }

    @Test fun noAnswerAfterTheRestartIsUnreachableAndALaterLookSettlesIt() {
        val run = run(20 to Uploaded, 30 to UploaderEnded(failed = false))
        assertEquals(OmiUpdateState.Restarting, run.at(209_999).state)
        val lost = run.at(210_000)
        assertEquals(OmiUpdateState.Unreachable, lost.state)
        assertEquals(OmiUpdateState.Installed, lost.after(RevisionRead("3.0.26"), 400_000).state)
        assertEquals(OmiUpdateState.NotInstalled("3.0.19"), lost.after(RevisionRead("3.0.19"), 400_000).state)
    }

    @Test fun anUploaderThatEndsWithoutSayingItSentAllStillWaitsForTheVersion() {
        val run = run(5 to Sent(200, 1000), 6 to UploaderEnded(failed = false))
        assertEquals(OmiUpdateState.Restarting, run.state)
        assertEquals(OmiUpdateState.NotInstalled("3.0.24"), run.after(RevisionRead("3.0.24"), 20_000).state)
    }

    @Test fun anUploaderThatNeverEndsRunsOutOfTimeAndOnlyALinkAfterItTells() {
        val lost = run(20 to Uploaded).at(200_000)
        assertEquals(OmiUpdateState.Unreachable, lost.state)
        assertEquals("the uploader may still hold it", lost, lost.after(RevisionRead("3.0.26"), 201_000))
        assertEquals(OmiUpdateState.Installed, lost.after(UploaderEnded(failed = true), 202_000).after(RevisionRead("3.0.26"), 210_000).state)
    }
}
