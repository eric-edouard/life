package com.ericedouard.life.pendant

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.pendant.PendantAlert.BatteryLow
import com.ericedouard.life.pendant.PendantAlert.CantSave
import com.ericedouard.life.pendant.PendantAlert.Disconnected
import com.ericedouard.life.pendant.PendantAlert.NoContact
import com.ericedouard.life.pendant.PendantAlert.PendantStorageLow
import com.ericedouard.life.pendant.PendantAlert.PhoneStorageLow
import com.ericedouard.life.pendant.PendantAlert.Reconnected
import com.ericedouard.life.pendant.PendantAlert.StorageNotReady
import com.ericedouard.life.settings.phone.PhoneSettings
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `IncidentsTests` and `PendantChangesTests`, for what an Omi can say. */
class PendantAlertsTest {
    class Shade : PendantNotices {
        val shown = mutableMapOf<PendantAlert, String>()
        val posts = mutableListOf<PendantAlert>()
        val scheduled = mutableMapOf<PendantAlert, Long>()

        override fun post(alert: PendantAlert, body: String) {
            shown[alert] = body
            posts += alert
        }

        override fun clear(alert: PendantAlert) {
            shown -= alert
        }

        override fun schedule(alert: PendantAlert, delayMillis: Long) {
            scheduled[alert] = delayMillis
        }

        override fun unschedule(alert: PendantAlert) {
            scheduled -= alert
        }
    }

    private val prefs = FakePreferences()
    private val shade = Shade()
    private var clock = 1_800_000_000_000L
    private var isSyncOn = true
    private var kind = PendantKind.Omi
    private var phone = PhoneSettings()
    private fun alerts() = PendantAlerts(prefs, shade, { isSyncOn }, { kind }, { clock }) { phone }
    private val alerts = alerts()

    private fun pass(minutes: Int) {
        clock += minutes * 60_000L
    }

    @Test fun lowBatteryIsSaidOncePerDischarge() {
        alerts.battery(21, false)
        assertEquals(emptyList<PendantAlert>(), shade.posts)
        alerts.battery(20, false)
        alerts.battery(12, null)
        alerts().battery(11, false)
        assertEquals("a restart tells nothing twice", listOf(BatteryLow), shade.posts)
        alerts.battery(25, false)
        assertEquals("hovering is not recovery", setOf(BatteryLow), shade.shown.keys)
        alerts.battery(25, true)
        assertEquals(emptySet<PendantAlert>(), shade.shown.keys)
        alerts.battery(9, true)
        assertEquals("charging", 1, shade.posts.size)
        alerts.battery(9, false)
        assertEquals(2, shade.posts.size)
    }

    @Test fun storageClearsOnlyWellAboveItsThreshold() {
        alerts.pendantStorage(0.09)
        alerts.pendantStorage(0.15)
        assertEquals(setOf(PendantStorageLow), shade.shown.keys)
        alerts.pendantStorage(1.0)
        alerts.phoneStorage((1L shl 30) - 1)
        alerts.phoneStorage(3L shl 29)
        assertEquals(setOf(PhoneStorageLow), shade.shown.keys)
        alerts.phoneStorage(2L shl 30)
        assertEquals(emptySet<PendantAlert>(), shade.shown.keys)
    }

    @Test fun aCopyThatWorksEndsTheOneThatCouldNotBeSaved() {
        alerts.saved(false)
        alerts.saved(false)
        assertEquals(listOf(CantSave), shade.posts)
        alerts.saved(true)
        assertEquals(emptySet<PendantAlert>(), shade.shown.keys)
    }

    @Test fun hisLevelsAndHisOffHold() {
        phone = PhoneSettings(pendantBatteryWarning = 0, pendantStorageWarning = 0)
        alerts.battery(1, false)
        alerts.pendantStorage(0.0)
        assertEquals("off", emptyList<PendantAlert>(), shade.posts)
        phone = PhoneSettings(pendantBatteryWarning = 30, pendantStorageWarning = 70)
        alerts.battery(30, false)
        alerts.pendantStorage(0.29)
        assertEquals(setOf(BatteryLow, PendantStorageLow), shade.shown.keys)
        alerts.battery(39, false)
        alerts.pendantStorage(0.39)
        assertEquals("hovering", 2, shade.shown.size)
        phone = PhoneSettings(pendantBatteryWarning = 0, pendantStorageWarning = 0)
        alerts.battery(30, false)
        alerts.pendantStorage(0.29)
        assertEquals("turned off, they go", emptySet<PendantAlert>(), shade.shown.keys)
    }

    @Test fun aShortLossStaysQuiet() = runBlocking {
        alerts.answered(0)
        alerts.whileLooking { assertEquals(PendantAlerts.DISCONNECTED_MILLIS, shade.scheduled[Disconnected]) }
        assertNull(shade.scheduled[Disconnected])
        // It ran all the same, a moment late.
        alerts.due(Disconnected)
        assertEquals(emptyList<PendantAlert>(), shade.posts)
    }

    @Test fun aLongLossIsSaidThenItsReturnWithWhatIsLeft() = runBlocking {
        alerts.answered(0)
        lose()
        assertEquals(setOf(Disconnected), shade.shown.keys)
        alerts.whileLooking { assertNull("said already", shade.scheduled[Disconnected]) }
        alerts().answered(1200)
        assertEquals(mapOf(Reconnected to "Copying what it recorded meanwhile."), shade.shown)
        alerts.answered(700)
        assertEquals("once", 2, shade.posts.size)
        alerts.copyEnded()
        assertEquals("it said a copy runs", emptySet<PendantAlert>(), shade.shown.keys)
        lose()
        assertEquals("lost again, its return is old news", setOf(Disconnected), shade.shown.keys)
        alerts.answered(0)
        assertEquals(mapOf(Reconnected to Reconnected.body), shade.shown)
    }

    @Test fun aPhoneThatIsNotLookingNeverSaysThePendantIsSilent() = runBlocking {
        alerts.answered(0)
        // A copy failed, the phone is full, or it waits before the next try: no connect is pending.
        runCatching { alerts.whileLooking { throw LinkLost() } }
        assertNull(shade.scheduled[Disconnected])
        alerts.due(Disconnected)
        assertEquals(emptyList<PendantAlert>(), shade.posts)
        alerts.whileLooking {
            alerts().due(Disconnected)
            assertEquals("a restarted app looks for nothing yet", emptyList<PendantAlert>(), shade.posts)
        }
        alerts().whileLooking { assertEquals("its next look counts anew", PendantAlerts.DISCONNECTED_MILLIS, shade.scheduled[Disconnected]) }
    }

    @Test fun bluetoothOffIsNotThePendantsDoing() = runBlocking {
        alerts.answered(0)
        alerts.whileLooking {
            alerts.phoneLetGo()
            assertNull(shade.scheduled[Disconnected])
            alerts.due(Disconnected)
        }
        alerts.whileLooking { assertNull("never met since", shade.scheduled[Disconnected]) }
        assertEquals(emptyList<PendantAlert>(), shade.posts)
    }

    @Test fun bluetoothOffAndOnEndsASilenceAndTheNextIsSaid() = runBlocking {
        alerts.answered(0)
        lose()
        alerts.phoneLetGo()
        alerts.answered(0)
        assertEquals(emptySet<PendantAlert>(), shade.shown.keys)
        lose()
        assertEquals(setOf(Disconnected), shade.shown.keys)
    }

    /** The phone waits 10 minutes for it. */
    private suspend fun lose() = alerts.whileLooking {
        pass(10)
        alerts.due(Disconnected)
    }

    /** WorkManager may run a dead process's job late, just as the app looks again and before that look replaces it. */
    @Test fun aLateJobSaysNothingOfALookThatJustBegan() = runBlocking {
        alerts.answered(0)
        alerts.whileLooking {
            pass(1)
            alerts.due(Disconnected)
            assertEquals(emptyList<PendantAlert>(), shade.posts)
            pass(9)
            alerts.due(Disconnected)
            assertEquals(listOf(Disconnected), shade.posts)
        }
    }

    @Test fun storageThatKeepsSilentIsSaidAndNeverCalledSafe() = runBlocking {
        alerts.answered(0)
        repeat(2) { alerts.storageNotReady() }
        assertEquals("its card may still be mounting", emptyList<PendantAlert>(), shade.posts)
        repeat(2) { alerts.storageNotReady() }
        assertEquals(listOf(StorageNotReady), shade.posts)
        lose()
        assertEquals("he walked off with it", StorageNotReady.body, shade.shown[Disconnected])
        pass(24 * 60)
        alerts.due(NoContact)
        assertEquals("nothing says its recordings are on it", StorageNotReady.body, shade.shown[NoContact])
        repeat(5) { alerts.storageNotReady() }
        assertEquals("its next failures don't take the day back", setOf(StorageNotReady, NoContact), shade.shown.keys)
        alerts.answered(0)
        assertEquals("what it says of its ring reads none of it", setOf(StorageNotReady, NoContact), shade.shown.keys)
        alerts.copied()
        assertEquals(emptySet<PendantAlert>(), shade.shown.keys)
    }

    @Test fun backWithASilentStorageOnlyThatIsSaid() = runBlocking {
        alerts.answered(0)
        lose()
        pass(24 * 60)
        alerts.due(NoContact)
        assertEquals(setOf(Disconnected, NoContact), shade.shown.keys)
        repeat(3) { alerts.storageNotReady() }
        assertEquals(setOf(StorageNotReady), shade.shown.keys)
    }

    @Test fun aReturnIsOldNewsOnceItsStorageIsSilent() = runBlocking {
        alerts.answered(0)
        lose()
        alerts.answered(0)
        assertEquals(setOf(Reconnected), shade.shown.keys)
        repeat(3) { alerts.storageNotReady() }
        assertEquals(setOf(StorageNotReady), shade.shown.keys)
    }

    @Test fun aLevelTurnedOffTakesItsAlertDownAtOnce() {
        alerts.battery(5, false)
        alerts.pendantStorage(0.01)
        phone = PhoneSettings(pendantBatteryWarning = 0)
        alerts.levelsChanged()
        assertEquals(setOf(PendantStorageLow), shade.shown.keys)
    }

    @Test fun aDayWithoutContactIsSaidAndContactEndsIt() {
        alerts.due(NoContact)
        assertEquals("before any contact", emptyList<PendantAlert>(), shade.posts)
        alerts.answered(0)
        assertEquals("the first day begins", PendantAlerts.NO_CONTACT_MILLIS, shade.scheduled.remove(NoContact))
        pass(5)
        alerts.copied()
        assertNull("counted anew at most every 15 minutes", shade.scheduled[NoContact])
        pass(12)
        alerts.answered(0)
        assertNull("an answer is no copy", shade.scheduled[NoContact])
        alerts.copied()
        assertEquals(PendantAlerts.NO_CONTACT_MILLIS, shade.scheduled[NoContact])
        pass(24 * 60)
        alerts.due(NoContact)
        assertEquals(setOf(NoContact), shade.shown.keys)
        alerts.answered(3)
        assertEquals(setOf(NoContact), shade.shown.keys)
        alerts.copied()
        assertEquals(emptySet<PendantAlert>(), shade.shown.keys)
    }

    /** Held too long after a press, a Limitless Pendant resets itself and erases what it holds. */
    @Test fun eachPendantIsRestartedItsOwnWay() = runBlocking {
        alerts.answered(0)
        lose()
        assertTrue("turn it off and on" in shade.shown.getValue(Disconnected))
        alerts.forget()
        kind = PendantKind.Limitless
        alerts.answered(0)
        lose()
        assertFalse("off and on" in shade.shown.getValue(Disconnected))
        assertTrue("Never hold it until purple" in shade.shown.getValue(Disconnected))
        for (alert in PendantAlert.entries.filter { it != StorageNotReady }) assertFalse(alert.body, "off and on" in alert.body)
    }

    @Test fun aPauseAndALossNeverContradictEachOther() = runBlocking {
        val paused = RecordingState.Paused
        val recording = RecordingState.Recording
        fun says(state: RecordingState, hasStopped: Boolean = false) = alerts.recording(state, isHis = false, hasStopped)
        alerts.answered(0)
        says(recording)
        says(paused)
        lose()
        assertEquals("paused, its absence is no news", setOf(PendantAlert.RecordingPaused), shade.shown.keys)
        says(RecordingState.Unknown)
        assertEquals("a link that went says nothing", setOf(PendantAlert.RecordingPaused), shade.shown.keys)
        says(recording)
        assertEquals(setOf(PendantAlert.RecordingResumed), shade.shown.keys)
        lose()
        assertEquals("it said so before it went", setOf(PendantAlert.RecordingResumed, Disconnected), shade.shown.keys)
        alerts.answered(0)
        says(paused, hasStopped = true)
        assertEquals(setOf(Reconnected, PendantAlert.RecordingStopped), shade.shown.keys)
        says(RecordingState.Failed(toRecord = true))
        assertTrue(PendantAlert.RecordingUnconfirmed in shade.shown)
        says(recording)
        assertEquals(setOf(Reconnected, PendantAlert.RecordingResumed), shade.shown.keys)
    }

    /** His pause is his choice: the iPhone still tells the day. */
    @Test fun aPendantHePausedIsNeverMissed() = runBlocking {
        for (isHis in listOf(true, false)) {
            alerts.forget()
            shade.posts.clear()
            alerts.answered(0)
            alerts.recording(RecordingState.Recording, isHis, hasStopped = false)
            alerts.recording(RecordingState.Paused, isHis, hasStopped = false)
            alerts.battery(5, false)
            alerts.pendantStorage(0.01)
            lose()
            pass(3 * 24 * 60)
            // A restart of the app forgets nothing of it.
            alerts().due(NoContact)
            assertEquals(if (isHis) emptyList() else listOf(PendantAlert.RecordingPaused), shade.posts)
            alerts.recording(RecordingState.Recording, isHis, hasStopped = false)
            alerts.battery(5, false)
            assertTrue("it records again", BatteryLow in shade.shown)
        }
    }

    /** No place is taken while it does: what it last said outlives the link and the app, and goes with the pendant. */
    @Test fun aPauseIsKnownUntilItRecordsAgain() {
        assertFalse("an Omi never says", alerts.saysPaused)
        alerts.recording(RecordingState.Paused, isHis = true, hasStopped = false)
        alerts.recording(RecordingState.Unknown, isHis = false, hasStopped = false)
        assertTrue(alerts().saysPaused)
        alerts.recording(RecordingState.Recording, isHis = true, hasStopped = false)
        assertFalse(alerts.saysPaused)
        alerts.recording(RecordingState.Paused, isHis = false, hasStopped = false)
        alerts.forget()
        assertFalse(alerts.saysPaused)
    }

    @Test fun oneThatStoppedByItselfIsStillMissed() = runBlocking {
        alerts.answered(0)
        alerts.recording(RecordingState.Recording, isHis = false, hasStopped = false)
        alerts.recording(RecordingState.Paused, isHis = false, hasStopped = true)
        pass(24 * 60)
        alerts.due(NoContact)
        assertEquals(listOf(PendantAlert.RecordingStopped, NoContact), shade.posts)
    }

    @Test fun syncOffTakesEverythingDownAndNothingSpeaksAfter() = runBlocking {
        alerts.answered(0)
        alerts.battery(5, false)
        alerts.whileLooking {
            isSyncOn = false
            alerts.syncOff()
        }
        assertEquals(emptySet<PendantAlert>(), shade.shown.keys)
        // What was under way as he turned it off.
        alerts.phoneStorage(0)
        alerts.pendantStorage(0.0)
        alerts.battery(1, false)
        alerts.saved(false)
        alerts.answered(3)
        lose()
        clock += 48 * 3_600_000L
        alerts.due(NoContact)
        assertEquals(listOf(BatteryLow), shade.posts)
        assertEquals(emptySet<PendantAlert>(), shade.scheduled.keys)
    }

    /** Turning sync off and on never clears a known pause, so no place is taken before the pendant answers; forgetting does. */
    @Test fun syncOffKeepsWhatItSaidOfRecordingAndForgetClearsIt() {
        kind = PendantKind.Limitless
        alerts.answered(0)
        alerts.recording(RecordingState.Paused, isHis = true, hasStopped = false)
        assertTrue(alerts.saysPaused)
        isSyncOn = false
        alerts.syncOff()
        assertEquals(emptySet<PendantAlert>(), shade.shown.keys)
        assertEquals(emptySet<PendantAlert>(), shade.scheduled.keys)
        assertTrue("still paused after sync off", alerts.saysPaused)
        assertTrue("survives a restart", alerts().saysPaused)
        isSyncOn = true
        assertTrue("still paused until it answers", alerts().saysPaused)
        alerts.recording(RecordingState.Recording, isHis = false, hasStopped = false)
        assertFalse(alerts.saysPaused)
        alerts.recording(RecordingState.Paused, isHis = false, hasStopped = false)
        alerts.forget()
        assertFalse(alerts.saysPaused)
    }

    /** #5294: after a pendant stops by itself, turning sync off and on must not turn it into a quiet owner pause. */
    @Test fun syncOffAndOnAfterSelfStopKeepsAlertsActive() = runBlocking {
        kind = PendantKind.Limitless
        alerts.answered(0)
        alerts.recording(RecordingState.Recording, isHis = false, hasStopped = false)
        alerts.recording(RecordingState.Paused, isHis = false, hasStopped = true)
        assertEquals(listOf(PendantAlert.RecordingStopped), shade.posts)

        isSyncOn = false
        alerts.syncOff()
        isSyncOn = true

        // First copy after sync returns reports Paused with hasStopped = false because RecordingControl kept its old off sign.
        alerts.answered(0)
        alerts.recording(RecordingState.Paused, isHis = false, hasStopped = false)
        alerts.battery(10, false)
        alerts.pendantStorage(0.05)
        lose()
        pass(24 * 60)
        alerts.due(NoContact)
        assertTrue(BatteryLow in shade.shown)
        assertTrue(PendantStorageLow in shade.shown)
        assertTrue(Disconnected in shade.shown)
        assertTrue(NoContact in shade.shown)

        // Forgetting the pendant clears the remembered self-stop.
        alerts.forget()
        alerts.answered(0)
        alerts.recording(RecordingState.Paused, isHis = false, hasStopped = false)
        alerts.battery(10, false)
        assertFalse("after forget, an unflagged pause is quiet", BatteryLow in shade.shown)
    }

    @Test fun theBatteryIsReadAsTheFirmwareWritesIt() {
        assertEquals(OmiBattery(87, true), OmiBattery.of(byteArrayOf(87), byteArrayOf(1)))
        assertEquals(OmiBattery(0, false), OmiBattery.of(byteArrayOf(0), byteArrayOf(0)))
        assertEquals("unknown is not a no", OmiBattery(50, null), OmiBattery.of(byteArrayOf(50), byteArrayOf(2)))
        assertNull(OmiBattery.of(null, byteArrayOf(1)))
        assertNull(OmiBattery.of(byteArrayOf(-1), null))
    }
}
