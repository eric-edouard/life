package com.ericedouard.life.pendant

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.settings.phone.PhoneSettings
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** What one copy does around the ring, and what the page is told of the link. */
class OmiCopiesTest {
    @get:Rule val folder = TemporaryFolder()

    private val store = PendantStore(FakePreferences())
    private val outbox by lazy { Outbox(folder.root) }
    private val shade = PendantAlertsTest.Shade()
    private var clock = 1_800_000_000_000L
    private val alerts = PendantAlerts(FakePreferences(), shade, { true }, { PendantKind.Omi }, { clock }) { PhoneSettings() }

    /** What happened, in order. */
    private val steps = mutableListOf<String>()

    private inner class Device(private val ring: FakeOmi) : OmiDevice, OmiRing by ring {
        var version: String? = "3.0.24"
        var losesLinkAtFacts = false

        override suspend fun setClock(unixMillis: Long) = Unit

        override suspend fun battery(): OmiBattery? {
            steps += "battery"
            if (losesLinkAtFacts) throw LinkLost()
            return OmiBattery(84, false)
        }

        override suspend fun firmware(): String? {
            steps += "firmware"
            return version
        }

        override suspend fun model() = "Omi CV 1"
    }

    private fun copies() = OmiCopies(
        "A", store, outbox, alerts, stayAwake = {}, upload = { isNew -> steps += if (isNew) "upload" else "upload what came" },
        phoneFree = { steps += "storage"; 8L shl 30 }, now = { clock },
    )

    private fun omi(records: Int, ringId: Long? = 7) = FakeOmi(ringId).apply { record(records) }

    /** Settled and sent first: a link lost while the Omi says how it is costs nothing of the copy. */
    @Test fun theRecordingsAreOnTheirWayBeforeAnythingElseIsAsked() = runBlocking {
        val device = Device(omi(20)).apply { losesLinkAtFacts = true }
        assertTrue(copies().copy(device) { steps += "settled" })
        assertEquals(listOf("settled", "upload", "storage", "battery", "firmware"), steps)
        assertEquals(PendantLink.Held, store.status.value.link)
        assertEquals(clock, store.status.value.omi.copiedAt)
        assertEquals("3.0.24", store.status.value.omi.firmware)
        assertNull("nothing was read", store.status.value.omi.battery)
        assertEquals(0, store.status.value.emptyDrains)
    }

    @Test fun consecutiveZeroRecordDrainsIncrementEmptyDrainsUntilAudioArrives() = runBlocking {
        val ring = omi(0)
        repeat(3) {
            ring.connect()
            copies().copy(Device(ring)) {}
            clock += 5 * 60_000L
        }
        assertEquals(3, store.status.value.emptyDrains)
        ring.record(5)
        ring.connect()
        copies().copy(Device(ring)) {}
        assertEquals(0, store.status.value.emptyDrains)
    }

    @Test fun aWatchedOmiIsAskedForItsBatteryAtMostOnceAMinute() = runBlocking {
        val device = Device(omi(1))
        repeat(3) { copies().copy(device) {}; clock += 10_000 }
        assertEquals(1, steps.count { it == "battery" })
        assertEquals(1, steps.count { it == "firmware" })
        clock += 60_000
        copies().copy(device) {}
        assertEquals(2, steps.count { it == "battery" })
    }

    @Test fun anOmiTooOldForTheRingSaysSo() = runBlocking {
        val ring = omi(0).apply { notReady = 100 }
        val old = runCatching { copies().copy(Device(ring).apply { version = "3.0.19" }) {} }.exceptionOrNull()
        assertEquals("3.0.19", (old as FirmwareTooOld).version)
        val other = runCatching { copies().copy(Device(ring)) {} }.exceptionOrNull()
        assertTrue("$other", other is StorageNotReady)
    }

    /** Its storage says how full it is and gives nothing: never taken for a sync. */
    @Test fun anOmiThatAnswersAndCannotBeReadIsToldAfterADay() = runBlocking {
        val ring = omi(600)
        copies().copy(Device(ring)) {}
        ring.record(20)
        ring.before = { if (it is OmiCommand.Read) throw ProtocolException("READ refused: 5") }
        shade.scheduled.clear()
        repeat(24) {
            clock += 3_600_000
            ring.connect()
            assertTrue(runCatching { copies().copy(Device(ring)) {} }.exceptionOrNull() is ProtocolException)
        }
        assertNull("no answer puts the day off", shade.scheduled[PendantAlert.NoContact])
        alerts.due(PendantAlert.NoContact)
        assertEquals(setOf(PendantAlert.NoContact), shade.shown.keys)
        ring.before = {}
        ring.connect()
        copies().copy(Device(ring)) {}
        assertEquals(emptySet<PendantAlert>(), shade.shown.keys)
    }

    /** A backlog that takes days, a stretch at a time: it does sync. */
    @Test fun aLongCopyThatBreaksOffStillCountsWhatItBrought() = runBlocking {
        val ring = omi(1_200)
        copies().copy(Device(omi(0))) {}
        clock += 23 * 3_600_000L
        ring.before = { if (it is OmiCommand.Read && it.from >= 500) throw LinkLost() }
        assertTrue(runCatching { copies().copy(Device(ring)) {} }.exceptionOrNull() is LinkLost)
        clock += 2 * 3_600_000L
        alerts.due(PendantAlert.NoContact)
        assertEquals(emptySet<PendantAlert>(), shade.shown.keys)
    }

    @Test fun thePhoneSaysThePendantIsSilentOnlyWhileItWaitsForIt() = runBlocking {
        alerts.answered(0)
        val arrives = CompletableDeferred<AutoCloseable>()
        val serves = CompletableDeferred<Unit>()
        val keeper = launch {
            pendantKeeper(store, alerts, open = { arrives.await() }, serve = { _, _ -> serves.complete(Unit); CompletableDeferred<Unit>().await() }, rest = {}).hold()
        }
        yield()
        assertEquals("while it waits", PendantAlerts.DISCONNECTED_MILLIS, shade.scheduled[PendantAlert.Disconnected])
        arrives.complete(AutoCloseable {})
        serves.await()
        assertNull("once connected", shade.scheduled[PendantAlert.Disconnected])
        keeper.cancelAndJoin()
    }

    @Test fun bluetoothOffIsSaidOnlyWhileItIsOffWithAnOmiOrNone() = runBlocking {
        val isOn = MutableStateFlow(false)
        val held = MutableStateFlow<String?>(null)
        val following = launch { followLink(isOn, store, alerts) { held.value = it; awaitCancellation() } }
        suspend fun says(link: PendantLink) = withTimeout(5_000) { store.status.first { it.link == link } }
        says(PendantLink.BluetoothOff)
        isOn.value = true
        says(PendantLink.Away)
        assertNull("none chosen", held.value)
        store.recorder = "A"
        withTimeout(5_000) { held.first { it == "A" } }
        isOn.value = false
        says(PendantLink.BluetoothOff)
        following.cancelAndJoin()
    }

    @Test fun aLinkThatOnlyComesAndGoesCountsAsApart() {
        var status = PendantStatus(syncing = true).after(LinkState.Waiting, 1_000)
        status = status.copying(1_200, 2_000).after(LinkState.Failed(LinkLost()), 3_000).after(LinkState.Waiting, 4_000)
        assertEquals(1_000L, status.apartSince)
        assertNull(status.catchUp)
        assertNull("being out of range says it", status.failure)
        assertNull(status.copied(5_000).apartSince)
        status = status.after(LinkState.Failed(PhoneFull()), 6_000)
        assertEquals(CopyFailure.PhoneFull, status.failure)
        assertEquals("said until a copy works", CopyFailure.PhoneFull, status.after(LinkState.Failed(LinkLost()), 7_000).failure)
        assertNull(status.copied(8_000).failure)
    }

    @Test fun anotherOmiStartsWithNothingKnownOfTheLast() = runBlocking {
        store.recorder = "A"
        copies().copy(Device(omi(1))) {}
        store.recorder = "a"
        assertEquals("the same one", 84, store.status.value.omi.battery)
        store.recorder = "B"
        assertEquals(OmiFacts(), store.status.value.omi)
        assertEquals(emptyList<BatteryStep>(), store.batterySteps)
    }
}
