package com.ericedouard.life.pendant

import com.ericedouard.life.pendant.BatteryLife.millisLeft
import com.ericedouard.life.pendant.BatteryLife.pace
import com.ericedouard.life.pendant.BatteryLife.seeing
import com.ericedouard.life.pendant.PendantReading.Line
import com.ericedouard.life.settings.phone.PhoneSettings
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val NOW = 1_800_000_000_000L

/** What the Pendant page says, with the iPhone's cases (`PendantReading`, `CatchUpProgress`, `BatteryLife`) for what an Omi can say. */
class PendantReadingTest {
    private val copied = PendantStatus(syncing = true).copied(NOW - 60_000)

    private fun read(
        status: PendantStatus, hasPendant: Boolean = true, isSyncOn: Boolean = true, access: NearbyAccess = NearbyAccess.Allowed,
        settings: PhoneSettings = PhoneSettings(),
    ) = PendantReading.of(status, hasPendant, isSyncOn, access, settings, NOW)

    @Test fun oneLineSaysTheState() {
        assertEquals(Line.NoPendant, read(copied, hasPendant = false).line)
        assertEquals(Line.SyncOff, read(copied, isSyncOn = false).line)
        assertEquals("nothing confirmed yet", Line.Checking, read(PendantStatus(syncing = true)).line)
        assertEquals(Line.SyncedAt(NOW - 60_000), read(copied).line)
        assertEquals("a short loss stays quiet", Line.SyncedAt(NOW - 60_000), read(copied.after(LinkState.Waiting, NOW - 30_000)).line)
        assertEquals(Line.OutOfRange, read(copied.after(LinkState.Waiting, NOW - 120_000)).line)
        assertEquals(Line.Syncing(25), read(copied.copying(1_000, NOW - 9_000).copying(750, NOW)).line)
        assertEquals("a routine copy is no news", Line.SyncedAt(NOW - 60_000), read(copied.copying(40, NOW)).line)
    }

    @Test fun eachProblemIsSaidOnceWithWhatToDo() {
        assertEquals(emptyList<PendantProblem>(), read(copied).problems)
        val unheard = PendantReading.of(copied, hasPendant = true, isSyncOn = true, NearbyAccess.Allowed, PhoneSettings(), NOW, hasUnheardForADay = true)
        assertEquals(listOf(PendantProblem.UnheardVoices), unheard.problems)
        assertEquals("Life couldn’t check some voices for a day.", PendantProblem.UnheardVoices.means)
        assertEquals(PendantFix.OpenNewVoices, PendantProblem.UnheardVoices.fix)
        assertEquals(listOf(PendantProblem.NotAllowed), read(copied, access = NearbyAccess.NotAsked).problems)
        assertEquals("asked for before anything else", listOf(PendantProblem.NotAllowed), read(copied, hasPendant = false, access = NearbyAccess.Refused).problems)
        assertEquals(listOf(PendantProblem.BluetoothOff), read(copied.copy(link = PendantLink.BluetoothOff)).problems)
        val full = read(copied.after(LinkState.Failed(PhoneFull()), NOW - 300_000).copy(phoneFree = 0))
        assertEquals("not twice, nor as out of range", listOf(PendantProblem.Copy(CopyFailure.PhoneFull)), full.problems)
        assertEquals(Line.NotConnected, full.line)
        val old = PendantProblem.Copy(CopyFailure.of(FirmwareTooOld("3.0.19"))!!)
        assertTrue(old.means, "3.0.19" in old.means)
    }

    @Test fun settingsHomeAndTheTabsSayWhatThePageSays() {
        fun home(status: PendantStatus, isSyncOn: Boolean = true, access: NearbyAccess = NearbyAccess.Allowed) =
            read(status, isSyncOn = isSyncOn, access = access).inShort(status.uploadError, isSyncOn) { "9:41" }
        val failed = copied.copy(uploadError = "Made up")
        assertEquals(PendantReading.InShort("Synced to this phone at 9:41", needsHim = false, isOn = true), home(copied))
        assertEquals(PendantReading.InShort("Synced to this phone at 9:41. The last upload failed.", needsHim = true, isOn = true), home(failed))
        assertEquals("a pause he chose", PendantReading.InShort("Sync is off", needsHim = false, isOn = false), home(failed.copy(syncing = false), isSyncOn = false))
        assertEquals(
            "left in another room", PendantReading.InShort("Out of range", needsHim = false, isOn = true), home(copied.after(LinkState.Waiting, NOW - 120_000)),
        )
        assertEquals(
            PendantReading.InShort("Not connected. Turn on Bluetooth.", needsHim = true, isOn = true), home(copied.copy(link = PendantLink.BluetoothOff)),
        )
        assertEquals(
            "away, and its storage is full too",
            PendantReading.InShort("Out of range. Keep it near your phone until it syncs.", needsHim = true, isOn = true),
            home(copied.after(LinkState.Waiting, NOW - 120_000).let { it.copy(omi = it.omi.copy(storageFree = 0.0)) }),
        )
        assertEquals(
            "taken back, with sync still on", PendantReading.InShort("Not connected. Allow Nearby devices for Life.", needsHim = true, isOn = true),
            home(copied.copy(syncing = false), access = NearbyAccess.NotAsked),
        )
        assertEquals(
            "a pause, refused for good", PendantReading.InShort("Sync is off", needsHim = false, isOn = false),
            home(copied, isSyncOn = false, access = NearbyAccess.Refused),
        )
        val paused = copied.copy(recording = RecordingState.Paused)
        assertEquals("he paused it", PendantReading.InShort("Paused", needsHim = false, isOn = true), home(paused))
        assertEquals("and left it", PendantReading.InShort("Out of range", needsHim = false, isOn = true), home(paused.after(LinkState.Waiting, NOW - 120_000)))
        for (refused in listOf(copied.copy(recording = RecordingState.Failed(toRecord = false)), copied.copy(recording = RecordingState.Failed(toRecord = true)))) assertEquals(
            PendantReading.InShort("Synced to this phone at 9:41. Try the Recording switch again.", needsHim = true, isOn = true), home(refused),
        )
        assertEquals(
            "refused, then left",
            PendantReading.InShort("Out of range. Bring it near your phone, then try again.", needsHim = true, isOn = true),
            home(copied.copy(recording = RecordingState.Failed(toRecord = false)).after(LinkState.Waiting, NOW - 120_000)),
        )
    }

    @Test fun withNoOmiWhatStopsTheSearchIsSaid() {
        fun without(access: NearbyAccess, isSyncOn: Boolean = true, link: PendantLink = PendantLink.Away) =
            read(PendantStatus(link = link), hasPendant = false, isSyncOn, access)
        assertEquals("turning sync on asks", emptyList<PendantProblem>(), without(NearbyAccess.NotAsked, isSyncOn = false).problems)
        assertEquals("taken back later", listOf(PendantProblem.NotAllowed), without(NearbyAccess.NotAsked).problems)
        assertEquals(listOf(PendantProblem.NotAllowed), without(NearbyAccess.Refused).problems)
        assertEquals(listOf(PendantProblem.BluetoothOff), without(NearbyAccess.Allowed, link = PendantLink.BluetoothOff).problems)
        assertEquals("it is searched for", emptyList<PendantProblem>(), without(NearbyAccess.Allowed).problems)
        for (access in NearbyAccess.entries) assertEquals(Line.NoPendant, without(access).line)
    }

    @Test fun anOldTimeoutIsNotWhyItIsAway() {
        fun timedOut(ago: Long) = copied.after(LinkState.Failed(IllegalStateException()), NOW - ago).copy(failure = CopyFailure.NotAnswering)
        assertEquals("it still connects", Line.NotConnected, read(timedOut(4 * 60_000)).line)
        assertEquals(listOf(PendantProblem.OutOfRange), read(timedOut(3 * 3_600_000)).problems)
        assertEquals(Line.OutOfRange, read(timedOut(3 * 3_600_000)).line)
        val silent = copied.after(LinkState.Failed(StorageNotReady()), NOW - 3 * 3_600_000)
        assertEquals("never hidden by distance", listOf(PendantProblem.Copy(CopyFailure.StorageNotReady)), read(silent).problems)
    }

    @Test fun whileItCopiesNothingSaysItIsOutOfReachOrSilent() {
        val night = NOW - 3 * 3_600_000
        assertEquals(emptyList<PendantProblem>(), read(copied.after(LinkState.Waiting, night).copying(1_000, NOW)).problems)
        val back = copied.after(LinkState.Failed(StorageNotReady()), night).copying(1_000, NOW)
        assertEquals(emptyList<PendantProblem>(), read(back).problems)
        val gone = back.after(LinkState.Failed(LinkLost()), NOW)
        assertEquals("its storage answered since", listOf(PendantProblem.OutOfRange), read(gone).problems)
    }

    @Test fun consecutiveEmptyDrainsWarnInsteadOfShowingGreen() {
        val twoEmpty = copied.copied(NOW - 10_000, records = 0).copied(NOW - 5_000, records = 0)
        assertEquals(emptyList<PendantProblem>(), read(twoEmpty).problems)
        val threeEmpty = twoEmpty.copied(NOW, records = 0)
        val reading = read(threeEmpty)
        assertEquals(listOf(PendantProblem.NoAudioArriving), reading.problems)
        assertTrue(reading.inShort(null, isSyncOn = true) { "9:41" }.needsHim)
        assertEquals(PendantGlance.Tone.NeedsHim, PendantGlance.of(reading, threeEmpty.omi, NOW) { "9:41" }.tone)
        // Charging or paused does not warn; a non-empty drain clears the streak.
        assertEquals(emptyList<PendantProblem>(), read(threeEmpty.copy(omi = threeEmpty.omi.copy(isCharging = true))).problems)
        assertEquals(emptyList<PendantProblem>(), read(threeEmpty.copy(recording = RecordingState.Paused)).problems)
        assertEquals(emptyList<PendantProblem>(), read(threeEmpty.copied(NOW + 1_000, records = 4)).problems)
    }

    @Test fun aPhoneWithRoomAgainIsNotSaidFull() {
        val full = copied.after(LinkState.Failed(PhoneFull()), NOW - 60_000).copy(phoneFree = 0)
        assertEquals(listOf(PendantProblem.Copy(CopyFailure.PhoneFull)), read(full).problems)
        assertEquals(listOf(PendantProblem.PhoneStorageLow), read(full.copying(1_000, NOW)).problems)
        assertEquals(emptyList<PendantProblem>(), read(full.copy(phoneFree = 8L shl 30)).problems)
    }

    /** Each with every state of the link: the switch it points to is there only while the link is up. */
    @Test fun aPauseNotConfirmedPointsToTheSwitchOnlyWhereItIs() {
        val failed = copied.copy(recording = RecordingState.Failed(toRecord = false))
        for (link in PendantLink.entries) {
            val problem = read(failed.copy(link = link, apartSince = NOW - 3_600_000)).problems.last()
            assertEquals("$link", link == PendantLink.Held || link == PendantLink.Copying, "switch" in problem.todo)
            assertTrue("never confirmed" in problem.means)
        }
    }

    @Test fun aPauseIsSaidUnlessSomethingElseStopsTheRecordings() {
        val paused = copied.copy(recording = RecordingState.Paused)
        assertEquals(Line.Paused, read(paused).line)
        assertEquals("a routine copy", Line.Paused, read(paused.copying(3, NOW)).line)
        assertEquals(Line.Syncing(0), read(paused.copying(5_000, NOW)).line)
        assertEquals(Line.NotConnected, read(paused.copy(link = PendantLink.BluetoothOff)).line)
        assertEquals(Line.NotConnected, read(paused.copy(failure = CopyFailure.CantSave, failedAt = NOW)).line)
        assertEquals(Line.Full, read(paused.copy(omi = paused.omi.copy(storageFree = 0.0))).line)
        assertEquals(Line.SyncOff, read(paused, isSyncOn = false).line)
    }

    @Test fun nothingSaysWhatOnlyThePendantKnows() {
        for (unknown in listOf("keeps", "stay on")) {
            for (alert in PendantAlert.entries) assertFalse(alert.body, unknown in alert.body)
            for (problem in listOf(PendantProblem.OutOfRange, PendantProblem.BluetoothOff, PendantProblem.Copy(CopyFailure.PhoneFull))) {
                assertFalse(problem.means, unknown in problem.means)
            }
        }
        val silent = copied.after(LinkState.Failed(StorageNotReady()), NOW).let { it.copy(omi = it.omi.copy(storageFree = 0.001)) }
        assertEquals("how full it was is old", listOf(PendantProblem.Copy(CopyFailure.StorageNotReady)), read(silent).problems)
    }

    @Test fun storageIsToldAtHisLevel() {
        fun at(free: Double, level: Int?) = read(copied.copy(omi = copied.omi.copy(storageFree = free)), settings = PhoneSettings(pendantStorageWarning = level))
        assertEquals(listOf(PendantProblem.PendantStorageLow), at(0.09, null).problems)
        assertEquals(emptyList<PendantProblem>(), at(0.11, null).problems)
        assertEquals("off", emptyList<PendantProblem>(), at(0.05, 0).problems)
        assertEquals("full is said whatever his level", listOf(PendantProblem.PendantFull), at(0.005, 0).problems)
        assertEquals(Line.Full, at(0.005, 0).line)
    }

    /** `left` seconds of audio every `every` seconds from 0. */
    private fun draining(from: Long, by: Long, every: Long, count: Int) =
        (1 until count).fold(CatchUp.of(from, 0)) { it, i -> it.after(from - by * i, every * i * 1_000) }

    @Test fun aBacklogSaysHowLongOnlyWithEnoughSignal() {
        assertNull("40 s of pace is too little", draining(3_600, 100, 10, 5).millisLeft(40_000))
        val steady = draining(3_600, 10, 10, 13)
        assertEquals(3_480_000L, steady.millisLeft(120_000))
        assertNull("a stall", steady.millisLeft(211_000))
        assertNull("almost done", draining(130, 10, 10, 13).millisLeft(120_000))
        assertNull("days is no estimate", draining(500_000, 1, 10, 13).millisLeft(120_000))
        val more = CatchUp.of(1_000, 0).after(1_200, 1_000)
        assertEquals("more recorded meanwhile never empties it", 0f, more.done)
        assertEquals("Almost caught up.", catchUpWords(CatchUp.of(500, 0), 0))
        assertEquals("1 hr 5 min of audio left on your pendant.", catchUpWords(CatchUp.of(39_000, 0), 0))
    }

    private fun drain(from: Int, points: Int, everyMinutes: Int, endingAgo: Long = 0): List<BatteryStep> {
        val start = NOW - endingAgo - points * everyMinutes * 60_000L
        return (0..points).map { BatteryStep(start + it * everyMinutes * 60_000L, from - it, isWatched = it > 0) }
    }

    @Test fun theBatterysPaceIsLearnedFromWholeSteps() {
        assertNull("too little seen", drain(80, 5, 30).pace(NOW))
        // The first step began before it was watched, so it is dropped.
        assertEquals(2.0, drain(90, 10, 30).pace(NOW)!!, 0.001)
        assertEquals(25 * 3_600_000L, drain(90, 10, 30).millisLeft(50, NOW))
        val rate = (drain(90, 20, 15, endingAgo = 28 * 86_400_000L) + drain(90, 20, 30)).pace(NOW)!!
        assertTrue("the last week weighs most: $rate", rate > 2 && rate < 2.2)
        val split = drain(90, 10, 30).mapIndexed { i, step -> step.copy(isWatched = i % 2 == 0) }
        assertNull("each step was seen in part", split.pace(NOW))
    }

    @Test fun aReadingIsKeptOnlyWhenSomethingChanged() {
        val first = emptyList<BatteryStep>().seeing(80, false, lastSeenAt = 0, now = NOW)
        assertFalse("nothing says what came before", first.single().isWatched)
        val watched = first.seeing(80, false, NOW, NOW + 300_000)
        assertTrue(watched.last().isWatched)
        assertEquals(watched, watched.seeing(80, false, NOW + 300_000, NOW + 600_000))
        assertEquals(79, watched.seeing(79, false, NOW + 300_000, NOW + 600_000).last().percent)
        assertFalse("on its charger", watched.seeing(79, true, NOW + 300_000, NOW + 600_000).last().isWatched)
        assertFalse("away for hours", watched.seeing(79, false, NOW + 300_000, NOW + 9_000_000).last().isWatched)
    }

    @Test fun theBatteryIsNeverSaidFresherThanItIs() {
        val omi = OmiFacts(battery = 84, isCharging = false, batteryAt = NOW)
        assertEquals("84%", batteryWords(omi, null, NOW) { "9:00" })
        assertEquals("84%, about 14 hr left", batteryWords(omi, 14 * 3_600_000L, NOW) { "9:00" })
        assertEquals("84%, charging", batteryWords(omi.copy(isCharging = true), 14 * 3_600_000L, NOW) { "9:00" })
        assertEquals("84% at 9:00", batteryWords(omi, 14 * 3_600_000L, NOW + 3_600_000) { "9:00" })
    }

    @Test fun amountsReadAsTime() {
        assertEquals("1 sec", audioWords(3))
        assertEquals("50 sec", audioWords(500))
        assertEquals("12 min", audioWords(7_200))
        assertEquals("2 hr", audioWords(72_000))
        assertEquals(listOf("1 min", "47 hr", "3 days"), listOf(5_000L, 47 * 3_600_000L, 80 * 3_600_000L).map(::roughWords))
    }

    @Test fun aVersionSaysWhatItMeansForHisRecordings() {
        assertTrue(OmiFirmware.isTooOld("3.0.19"))
        assertFalse(OmiFirmware.isTooOld("v3.0.20"))
        assertFalse("unread is not old", OmiFirmware.isTooOld(null))
        assertEquals(listOf(false, true, true, false), listOf("3.0.20", "3.0.21", "3.0.23-beta", "3.0.24").map(OmiFirmware::freesOnDelivery))
        assertEquals(listOf(true, true, false), listOf("3.0.20", "3.0.21", "3.0.22").map { OmiFirmware.cantUpdateWirelessly("Omi CV 1", it) })
        assertFalse("another model", OmiFirmware.cantUpdateWirelessly("Omi Glass", "3.0.21"))
        assertEquals("3.1.0", OmiFirmware.words("3.1"))
        assertNull(OmiFirmware.words("dev"))
    }

    @Test fun aCopyComesWhenHeAsksAndOftenerWhileHeLooks() = runBlocking {
        val next = NextCopy()
        next.ask()
        next.pause(1)
        val waiting = async { next.pause(60_000) }
        yield()
        assertFalse("asked while a copy ran: that copy was the answer", waiting.isCompleted)
        next.ask()
        withTimeout(5_000) { waiting.await() }
        next.isWatched.value = true
        withTimeout(5_000) { next.pause(60_000, watchedMillis = 1) }
    }
}
