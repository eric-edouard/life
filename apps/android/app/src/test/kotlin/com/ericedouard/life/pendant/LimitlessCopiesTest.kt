package com.ericedouard.life.pendant

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.press.PressMode
import com.ericedouard.life.settings.phone.PhoneSettings
import java.io.IOException
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** The iPhone's `DrainCoordinatorTests` for the Limitless Pendant, on Android's outbox. */
class LimitlessCopiesTest {
    @get:Rule val folder = TemporaryFolder()

    private val store = PendantStore(FakePreferences())
    private var diskFull = false
    private val outbox by lazy { Outbox(folder.root) { _, channel -> if (diskFull) throw IOException("No space left") else channel.force(true) } }
    private val shade = PendantAlertsTest.Shade()
    private val alerts = PendantAlerts(FakePreferences(), shade, { true }, { PendantKind.Limitless }, { clock }) { PhoneSettings() }
    private var clock = 1_800_000_000_000L
    private var settled = 0
    private val state get() = store.status.value.recording
    private val uploads = mutableListOf<Boolean>()
    private val presses = mutableListOf<Pair<com.ericedouard.life.press.ButtonReport, PressMode>>()

    /** One link, until `whileUp` is through; without it, until the link fails by itself. */
    private fun link(pendant: FakeLimitless, address: String = "A", whileUp: (suspend () -> Unit)?): Throwable = runBlocking {
        pendant.connect()
        val copies = LimitlessCopies(
            address, store, outbox, alerts, stayAwake = {}, rest = {}, upload = { uploads += it }, pressed = { press, mode -> presses += press to mode }, phoneFree = { 8L shl 30 },
            watchedMillis = { 10_000 }, waits = LimitlessCopies.Waits(reply = 300, idle = 80, flush = 10, confirm = 20),
        )
        val serving = async { runCatching { copies.serve(pendant) { settled++ } }.exceptionOrNull()!! }
        if (whileUp != null) {
            withTimeout(10_000) { whileUp() }
            pendant.drop()
        }
        withTimeout(10_000) { serving.await() }
    }

    private suspend fun until(isSo: () -> Boolean) {
        while (!isSo()) delay(2)
    }

    private fun fails(pendant: FakeLimitless) = link(pendant, whileUp = null)

    private fun waiting(): List<Long> {
        outbox.close()
        return outbox.files().flatMap { Outbox.records(it) }.map { it.first }
    }

    @Test fun itsPagesAreStoredThenFreedInBatchesAndTheOneBeingWrittenIsLeft() {
        val pendant = FakeLimitless().apply { seal(60) }
        val stored = mutableListOf<Long>()
        pendant.before = { if (it is LimitlessCommand.Free) stored += outbox.count }
        assertTrue(link(pendant) { until { settled == 1 && pendant.kept.isEmpty() } } is LinkLost)
        assertEquals((1L..60).toList(), waiting().map(Band::seq))
        assertEquals(60L, pendant.freed.last())
        assertTrue("stored before each was freed", pendant.freed.zip(stored).all { (freed, count) -> count >= freed })
        assertTrue("in few writes", pendant.freed.size <= 60 / LimitlessCopies.FREE_EVERY + 1)
        assertEquals("the clock first, before anything is read", LimitlessCommand.SetClock::class, pendant.sent.first()::class)
        assertEquals("a page is 100 ms here", 100L, store.status.value.recordMillis)
    }

    /** No poll: the link stays, and each page comes as it is sealed. */
    @Test fun newPagesArriveByThemselvesAndAreFreedAtTheNextLook() {
        val pendant = FakeLimitless().apply { seal(3) }
        link(pendant) {
            until { settled == 1 }
            pendant.seal(2)
            until { outbox.count == 5L }
            assertEquals("a few pages are no reason for a write", 3L, pendant.freed.last())
            store.nextCopy.ask()
            until { settled == 2 }
            assertEquals(5L, pendant.freed.last())
        }
        assertEquals("asked for once", 1, pendant.sent.count { it == LimitlessCommand.SendPages })
        assertEquals(PendantLink.Held, store.status.value.link)
    }

    @Test fun aPageLostOnTheAirIsAskedForAgainAndNothingPastItIsFreed() {
        val pendant = FakeLimitless().apply { seal(40); lost[10] = 1 }
        link(pendant) { until { settled == 1 } }
        assertEquals((1L..40).toList(), waiting().map(Band::seq).sorted())
        assertTrue("never past the hole", pendant.freed.first() <= 9 || pendant.sent.indexOfLast { it == LimitlessCommand.SendPages } < pendant.sent.indexOfFirst { it is LimitlessCommand.Free })
    }

    @Test fun aPageThatNeverComesIsNeverSkipped() {
        val pendant = FakeLimitless().apply { seal(40); lost[10] = 100 }
        assertTrue(fails(pendant) is ProtocolException)
        assertEquals("the rest is kept here", 39, waiting().size)
        assertTrue(pendant.freed.all { it < 10 })
        assertEquals(0, settled)
        assertTrue(10L in pendant.kept)
    }

    @Test fun aFullPendantJustEmptiedIsNotSaidFull() {
        val pendant = FakeLimitless().apply { capacity = 40; seal(40) }
        link(pendant) {
            until { settled == 1 && store.status.value.omi.storageFree == 1.0 }
            assertEquals(emptyList<PendantAlert>(), shade.posts)
        }
        pendant.seal(39)
        pendant.before = { if (it == LimitlessCommand.SendPages) throw LinkLost() }
        fails(pendant)
        assertEquals("nothing came off it", setOf(PendantAlert.PendantStorageLow), shade.shown.keys)
    }

    /** It answers, and its first page never comes. */
    @Test fun oneThatCannotBeReadIsToldAfterADay() {
        val pendant = FakeLimitless().apply { seal(3) }
        link(pendant) { until { settled == 1 } }
        pendant.seal(3)
        lost(pendant)
        shade.scheduled.clear()
        clock += 24 * 3_600_000L
        assertTrue(fails(pendant) is ProtocolException)
        assertEquals("its answer is no sync", null, shade.scheduled[PendantAlert.NoContact])
        alerts.due(PendantAlert.NoContact)
        assertEquals(setOf(PendantAlert.NoContact), shade.shown.keys)
        pendant.lost.clear()
        link(pendant) { until { settled == 2 } }
        assertEquals(emptySet<PendantAlert>(), shade.shown.keys)
    }

    private fun lost(pendant: FakeLimitless) = pendant.kept.forEach { pendant.lost[it] = 100 }

    @Test fun aFullPhoneFreesNothing() {
        val pendant = FakeLimitless().apply { seal(5) }
        diskFull = true
        assertTrue(fails(pendant) is IOException)
        assertEquals(emptyList<Long>(), pendant.freed)
        diskFull = false
        link(pendant) { until { settled == 1 } }
        assertEquals((1L..5).toList(), waiting().map(Band::seq))
    }

    @Test fun aLostLinkKeepsWhatCameAndCountsNothingTwice() {
        val pendant = FakeLimitless().apply { seal(10) }
        // Its answer to the first pages is all that got through before the link went.
        pendant.before = { if (it is LimitlessCommand.Free) throw LinkLost() }
        assertTrue(fails(pendant) is LinkLost)
        assertEquals(10L, outbox.count)
        assertEquals("what came goes up at once", false, uploads.last())
        pendant.before = {}
        link(pendant) { until { settled == 1 } }
        assertEquals(10L, outbox.count)
        assertEquals(10L, pendant.freed.last())
    }

    @Test fun oneBondedWithAnotherDeviceSaysNothing() {
        val pendant = FakeLimitless().apply { seal(5); isSilent = true }
        assertTrue(fails(pendant) is NoAnswer)
        assertTrue(pendant.sent.none { it == LimitlessCommand.SendPages || it is LimitlessCommand.Free })
    }

    @Test fun oneThatDoesNotSayWhoItIsIsCopiedAllTheSame() {
        val pendant = FakeLimitless().apply { seal(5); saysWhoItIs = false }
        link(pendant) { until { settled == 1 } }
        assertEquals(5, waiting().size)
    }

    @Test fun aClearedFlashThatSaysSoIsANewLife() {
        val pendant = FakeLimitless(storageInstance = 1).apply { seal(3) }
        link(pendant) { until { settled == 1 } }
        val first = store.lifeBase
        link(pendant) { until { settled == 2 } }
        assertEquals("the same life", first, store.lifeBase)
        pendant.clear()
        pendant.storageInstance = 2
        pendant.seal(2) { limitlessPage(it, session = 9) }
        link(pendant) { until { settled == 3 } }
        assertNotEquals(first, store.lifeBase)
        assertEquals((1L..3).map { first + it } + (1L..2).map { store.lifeBase + it }, waiting())
    }

    /** Its numbers began again and it says nothing of it: other bytes at a number held here. */
    @Test fun aClearedFlashIsSeenByItsNumbersToo() {
        val pendant = FakeLimitless().apply { seal(5) }
        link(pendant) { until { settled == 1 } }
        val first = store.lifeBase
        pendant.clear()
        pendant.seal(4) { limitlessPage(it, session = 9) }
        link(pendant) { until { settled == 2 } }
        assertEquals((1L..5).map { first + it } + (1L..4).map { store.lifeBase + it }, waiting())
        assertEquals(4L, pendant.freed.last())
    }

    @Test fun anotherPendantNeverSharesNumbers() {
        link(FakeLimitless().apply { seal(3) }) { until { settled == 1 } }
        link(FakeLimitless(storageInstance = 7).apply { seal(3) }, address = "B") { until { settled == 2 } }
        assertEquals(6, waiting().toSet().size)
    }

    @Test fun hisPauseIsDoneOnceThePendantSaysSo() {
        val pendant = FakeLimitless().apply { seal(3) }
        link(pendant) {
            until { settled == 1 && state is RecordingState.Recording }
            store.recordingAsked.send(false)
            until { state is RecordingState.Paused }
            store.recordingAsked.send(true)
            until { state is RecordingState.Recording }
        }
        assertEquals(listOf(LimitlessCommand.StopRecording, LimitlessCommand.StartRecording), pendant.sent.filter { it == LimitlessCommand.StopRecording || it == LimitlessCommand.StartRecording })
        assertEquals("he saw it here", emptyMap<PendantAlert, String>(), shade.shown)
    }

    @Test fun aPauseItIgnoresIsSaidToHaveFailed() {
        val pendant = FakeLimitless().apply { seal(3); isDeaf = true }
        link(pendant) {
            until { settled == 1 }
            store.recordingAsked.send(false)
            until { state is RecordingState.Asked }
            until { state is RecordingState.Failed }
        }
        assertEquals(setOf(PendantAlert.RecordingUnconfirmed), shade.shown.keys)
    }

    @Test fun aPauseItRefusesIsSaidAtOnce() {
        link(FakeLimitless().apply { seal(3); refusesPause = true }) {
            until { settled == 1 }
            store.recordingAsked.send(false)
            until { state is RecordingState.Failed }
        }
    }

    /** A pause he asked for while it was away would surprise him later. */
    @Test fun aSwitchTouchedBeforeTheLinkIsNotCarriedOver() {
        store.recordingAsked.trySend(false)
        val pendant = FakeLimitless().apply { seal(3) }
        link(pendant) { until { settled == 1 }; delay(60) }
        assertTrue(LimitlessCommand.StopRecording !in pendant.sent)
    }

    @Test fun aPauseMadeOnThePendantIsReflectedAndTold() {
        val pendant = FakeLimitless().apply { seal(3) }
        link(pendant) {
            until { settled == 1 && state is RecordingState.Recording }
            pendant.pressLong()
            until { state is RecordingState.Paused }
        }
        assertEquals(setOf(PendantAlert.RecordingPaused), shade.shown.keys)
        assertTrue(LimitlessCommand.StartRecording !in pendant.sent)
    }

    @Test fun aShortPressIsToldOnceAndPausesNothing() {
        val pendant = FakeLimitless().apply { seal(3) }
        val at = System.currentTimeMillis()
        link(pendant) {
            until { settled == 1 && state is RecordingState.Recording }
            pendant.pressShort(at)
            pendant.sayPress(at)
            pendant.pressLong()
            until { state is RecordingState.Paused }
            pendant.pressShort(at + 1_000)
            until { presses.size == 2 }
        }
        link(pendant) {
            until { settled == 2 }
            pendant.sayPress(at + 1_000)
            pendant.pressShort(at + 2_000)
            until { presses.size == 3 }
        }
        assertEquals(at, presses.first().first.at)
        assertEquals("only the held button pauses", listOf(PressMode.Recording, PressMode.Paused), presses.take(2).map { it.second })
        assertEquals("each its own", 3, presses.map { it.first.at }.toSet().size)
    }

    @Test fun pressStatusProbeAcceptsOnlyMatchingRequestNumberAndNeverOverlapsConfirming() {
        val pendant = FakeLimitless().apply { seal(3); recording = 0 }
        link(pendant) {
            until { settled == 1 && store.status.value.omi.storageFree != null }
            delay(20)
            // Matching numbered reply succeeds.
            val ok = PendantStore.PressStatusProbe()
            store.pressStatusAsked.send(ok)
            val status = ok.result.await()
            assertEquals(RecordingReport.NotRecording, status?.recording)
            assertEquals(4L, status?.storage?.newest)

            // Wrong request number is ignored (times out to null).
            pendant.statusReplyRequestOverride = 999L
            val wrong = PendantStore.PressStatusProbe()
            store.pressStatusAsked.send(wrong)
            assertEquals(null, wrong.result.await())

            // Unnumbered reply is ignored (times out to null).
            pendant.statusReplyRequestOverride = null
            pendant.numberStatusReplies = false
            val unnumbered = PendantStore.PressStatusProbe()
            store.pressStatusAsked.send(unnumbered)
            assertEquals(null, unnumbered.result.await())

            // While confirming a recording command, probe returns null immediately without overlapping.
            pendant.numberStatusReplies = true
            pendant.recording = 1
            pendant.isDeaf = true
            store.recordingAsked.send(false)
            until { state is RecordingState.Asked }
            val overlapping = PendantStore.PressStatusProbe()
            store.pressStatusAsked.send(overlapping)
            assertEquals(null, overlapping.result.await())
        }
    }

    @Test fun pageEndsWithStopSessionParsesStorageStatusField12() {
        val withStop = LimitlessPage(
            ProtoWriter().number(2, 1).number(3, 3).number(5, 10).message(6) {
                number(1, RECORDED_AT)
                message(3) { number(1, 0); message(2) { bytes(4, ByteArray(8) { 1 }) } }
                message(3) { number(1, 20); message(12) { number(2, 1) } }
            }.bytes,
        )
        assertTrue(withStop.endsWithStopSession)

        val audioAfterStop = LimitlessPage(
            ProtoWriter().number(2, 1).number(3, 3).number(5, 11).message(6) {
                number(1, RECORDED_AT)
                message(3) { number(1, 0); message(12) { number(2, 1) } }
                message(3) { number(1, 20); message(2) { bytes(4, ByteArray(8) { 1 }) } }
            }.bytes,
        )
        assertTrue(!audioAfterStop.endsWithStopSession)
    }

    /** It says "not recording" at every silence. */
    @Test fun aSilenceIsNotAPause() {
        val pendant = FakeLimitless().apply { seal(3); recording = 0 }
        link(pendant) { until { settled == 1 && state is RecordingState.Recording } }
        assertEquals(emptyMap<PendantAlert, String>(), shade.shown)
    }

    /** Started again away from the phone: its pages carry no time until the clock is set, and the first page after it times them all. */
    @Test fun pagesFromBeforeItsClockWasSetAreTimedByTheFirstOneAfter() {
        val pendant = FakeLimitless().apply { seal(3) { limitlessPage(it, openedAt = it * 1_000) } }
        store.recorder = "A"
        val clock = LimitlessClock(store) { RECORDED_AT }
        fun timed() = outbox.files().flatMap { Outbox.records(it) }.map { (page, raw) -> clock.openedAt(page, LimitlessPage(raw)) }
        link(pendant) {
            until { settled == 1 }
            assertEquals(listOf(null, null, null), timed())
            assertTrue("nothing goes up yet", outbox.files().flatMap { Outbox.records(it) }.all { (page, raw) -> clock.isAwaited(page, LimitlessPage(raw)) })
            // The one being written when the clock was set was opened before it.
            pendant.seal { limitlessPage(it, openedAt = it * 1_000) }
            pendant.seal()
            store.nextCopy.ask()
            until { settled == 2 }
        }
        assertEquals((1L..5).map { RECORDED_AT + it * 1_000 }, timed())
        assertEquals(1, store.clockAnchors.size)
    }
}
