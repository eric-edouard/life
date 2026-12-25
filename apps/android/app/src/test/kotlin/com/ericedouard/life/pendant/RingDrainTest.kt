package com.ericedouard.life.pendant

import com.ericedouard.life.FakePreferences
import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** The iPhone's `OmiDrainTests`, on Android's outbox. */
class RingDrainTest {
    @get:Rule val folder = TemporaryFolder()

    private val store = PendantStore(FakePreferences())
    private var diskFull = false
    private val outbox by lazy { Outbox(folder.root) { _, channel -> if (diskFull) throw IOException("No space left") else channel.force(true) } }

    private fun drain(omi: FakeOmi, address: String = "A") = runBlocking { omi.connect(); RingDrain(omi, address, store, outbox).run() }

    private fun fails(omi: FakeOmi, dropAfter: Int = Int.MAX_VALUE, address: String = "A"): Throwable = runBlocking {
        omi.connect()
        omi.dropAfter = dropAfter
        runCatching { RingDrain(omi, address, store, outbox).run() }.exceptionOrNull() ?: error("the copy worked")
    }

    /** What waits, by page, each once. */
    private fun waiting() = outbox.files().flatMap { Outbox.records(it) }.also { all ->
        assertEquals("no record twice", all.size, all.map { it.first }.toSet().size)
        assertEquals("the count is true", all.size.toLong(), outbox.count)
    }

    private fun assertHolds(vararg expected: Pair<Long, ByteArray>) =
        assertEquals(expected.map { it.first to it.second.toList() }, waiting().sortedBy { it.first }.map { it.first to it.second.toList() })

    @Test fun aRingWithAnIdIsCopiedInWindowsAndFreedOnlyOnceStored() {
        val omi = FakeOmi(ringId = 7).apply { record(1_200) }
        val stored = mutableListOf<Long>()
        omi.before = { if (it is OmiCommand.AdvanceId) stored += outbox.count }
        val got = drain(omi)
        assertEquals(1_200, got.records)
        assertTrue(got.recordsWhileHeld)
        assertEquals(listOf(500L, 1_000L, 1_200L), omi.freed)
        assertEquals("stored before each ADVANCE", omi.freed, stored)
        assertEquals((0L until 1_200).toList(), waiting().map { it.first - store.lifeBase })
        assertEquals("files of one upload each", listOf(500, 500, 200), outbox.files().map { Outbox.records(it).count() })
    }

    @Test fun aRingThatFreesOnDeliveryIsReadInFewWindowsAndLetGo() {
        val omi = FakeOmi().apply { record(1200) }
        val stored = mutableListOf<Long>()
        omi.before = { if (it is OmiCommand.Read) stored += outbox.count }
        val got = drain(omi)
        assertEquals(1200, got.records)
        assertFalse(got.recordsWhileHeld)
        assertEquals("each stop loses speech; the next window only once the last is stored", listOf(0L, 500L, 1000L), stored)
        assertEquals(1200, waiting().size)
    }

    /** An id alone doesn't say the Omi records while a phone holds it. */
    @Test fun onlyFirmwareThatSaysSoIsHeld() {
        assertFalse(drain(FakeOmi(ringId = 7, livePersist = false)).recordsWhileHeld)
        assertTrue(drain(FakeOmi(ringId = 7)).recordsWhileHeld)
    }

    @Test fun aLostLinkKeepsWhatCameFreesNothingAndCountsNothingTwice() {
        val omi = FakeOmi(ringId = 7).apply { record(300) }
        assertTrue(fails(omi, dropAfter = 100) is LinkLost)
        val kept = outbox.count
        assertTrue("whole records that came are kept", kept in 1L until 300L)
        assertEquals(emptyList<Long>(), omi.freed)
        // The ring still holds all of them, and sends the first ones again.
        assertEquals(300, drain(omi).records)
        assertEquals(300, waiting().size)
        assertEquals(listOf(300L), omi.freed)
    }

    @Test fun aLostLinkOnOlderFirmwareLosesNothingThatArrived() {
        val omi = FakeOmi().apply { record(36) }
        assertTrue(fails(omi, dropAfter = 20) is LinkLost)
        assertEquals("18 notifications of 243 bytes: 9 whole records", 9, waiting().size)
    }

    @Test fun aFullDiskFreesNothingAndTheSameRecordsAreCountedOnce() {
        val omi = FakeOmi(ringId = 7).apply { record(40) }
        outbox.count
        diskFull = true
        assertTrue(fails(omi) is IOException)
        assertEquals(emptyList<Long>(), omi.freed)
        diskFull = false
        drain(omi)
        assertEquals(40, waiting().size)
        assertEquals(listOf(40L), omi.freed)
    }

    @Test fun aRingClearedWithANewIdIsANewLife() {
        val omi = FakeOmi(ringId = 7).apply { record(5) }
        drain(omi)
        omi.clear(newId = 8)
        omi.record(9) { omiRecord(it, ring = 2) }
        drain(omi)
        assertEquals(List(5) { Band.base(1) + it } + List(9) { Band.base(2) + it }, waiting().map { it.first }.sorted())
        assertEquals(8L, store.ringId)
    }

    @Test fun aRingClearedDuringTheReadFreesNothingOfTheNewOne() {
        val omi = FakeOmi(ringId = 7).apply { record(5) }
        omi.before = { if (it is OmiCommand.AdvanceId && it.ringId == 7L) { omi.clear(newId = 8); omi.record(3) } }
        assertEquals(5, drain(omi).records)
        assertEquals(0L, omi.read)
        drain(omi)
        assertEquals(8, waiting().size)
    }

    @Test fun aRingWithoutAnIdWhoseNumbersFellIsANewLife() {
        val omi = FakeOmi().apply { record(10) }
        drain(omi)
        omi.clear()
        omi.record(4) { omiRecord(it, ring = 2) }
        drain(omi)
        assertEquals(List(10) { it.toLong() } + List(4) { Band.base(1) + it }, waiting().map { it.first }.sorted())
    }

    /** Cleared, then recorded past what the phone holds: the numbers hide it, the bytes don't, and the Omi has already
     * freed them. */
    @Test fun aRingWithoutAnIdClearedUnseenLosesNothing() {
        val omi = FakeOmi().apply { record(3) }
        drain(omi)
        omi.clear()
        omi.record(6) { omiRecord(it, ring = 2) }
        assertEquals(6, drain(omi).records)
        assertHolds(
            *Array(3) { it.toLong() to omiRecord(it.toLong()) },
            *Array(6) { Band.base(1) + it to omiRecord(it.toLong(), ring = 2) },
        )
    }

    @Test fun recordsTheRingOverwroteAreAHole() {
        val omi = FakeOmi(ringId = 7).apply { record(10) }
        drain(omi)
        omi.record(20)
        omi.overwrite(5)
        assertEquals(15, drain(omi).records)
        assertEquals((0L until 10).toList() + (15L until 30), waiting().map { it.first - store.lifeBase }.sorted())
    }

    @Test fun anotherOmiNeverSharesALife() {
        val first = FakeOmi().apply { record(5) }
        drain(first, "A")
        // The other holds more than the first ever did: its numbers alone don't show it is another's.
        val other = FakeOmi().apply { record(9) { omiRecord(it, ring = 2) } }
        drain(other, "B")
        assertHolds(
            *Array(5) { it.toLong() to omiRecord(it.toLong()) },
            *Array(9) { Band.base(1) + it to omiRecord(it.toLong(), ring = 2) },
        )
        drain(other, "B")
        assertEquals("copied again, it stays in its life", Band.base(1), store.lifeBase)
    }

    /** The app is updated in the middle of a copy, from the one source to a source per Omi: what the old one stored stays in
     * its source, copied again or not, and only what follows goes to the new one. */
    @Test fun anUpdateMidCopySplitsTheLifeOnceAndRepeatsNothing() {
        val omi = FakeOmi(ringId = 7).apply { record(300) }
        store.newLife("A", 7)
        store.lastSeq = 59
        store.sharedThrough = null
        drain(omi)
        fun bySource() = outbox.files().groupBy({ Outbox.sourceOf(it) }) { file -> Outbox.records(file).map { it.first - store.lifeBase }.toList() }
            .mapValues { it.value.flatten() }
        assertEquals(mapOf("android-omi" to (0L..59).toList(), "android-omi-a" to (60L..299).toList()), bySource())
        omi.record(10)
        drain(omi)
        assertEquals((60L..309).toList(), bySource()["android-omi-a"])
        // A cleared ring is a new life, all in its own source.
        omi.clear(newId = 8)
        omi.record(5)
        drain(omi)
        assertEquals(60, bySource()["android-omi"]?.size)
        assertEquals(255, bySource()["android-omi-a"]?.size)
    }

    /** What the first Omi still brings as he chooses the other is freed on it already: it stays in its own life. */
    @Test fun anotherOmiChosenDuringACopyMixesNothing() {
        store.recorder = "AA"
        val first = FakeOmi().apply { record(36) }
        first.before = { if (it is OmiCommand.Read) store.recorder = "BB" }
        fails(first, dropAfter = 20, address = "A")
        drain(FakeOmi().apply { record(50) { omiRecord(it, ring = 2) } }, "B")
        assertHolds(
            *Array(9) { it.toLong() to omiRecord(it.toLong()) },
            *Array(50) { Band.base(1) + it to omiRecord(it.toLong(), ring = 2) },
        )
    }

    /** The field report (#4635): the Omi answered that its card wasn't ready, and the phone waited on in silence. */
    @Test fun storageNotReadyIsAskedAgainThenSaid() {
        val omi = FakeOmi(ringId = 7).apply { record(2); notReady = 1 }
        assertEquals(2, drain(omi).records)
        omi.notReady = RingDrain.INFO_TRIES
        assertTrue(fails(omi) is StorageNotReady)
        assertEquals(listOf(2L), omi.freed)
    }

    @Test fun anEmptyRingAsksForNothing() {
        val omi = FakeOmi(ringId = 7)
        assertEquals(0, drain(omi).records)
        assertEquals(listOf<OmiCommand>(OmiCommand.Info), omi.sent)
    }

    /** An upload that finds a conflict moves the life while a copy runs: what comes after goes to the new band. */
    @Test fun aLifeMovedDuringACopyLosesNothing() {
        val omi = FakeOmi(ringId = 7).apply { record(600) }
        var moved = false
        omi.before = {
            if (it is OmiCommand.Read && it.from == 500L && !moved) {
                moved = true
                synchronized(outbox) {
                    val conflict = store.lifeBase
                    val base = store.rebandFrom(conflict)
                    outbox.renumber { page -> Uploader.rebanded(page, conflict, base) }
                }
            }
        }
        drain(omi)
        assertEquals(List(600) { Band.base(2) + it }, waiting().map { it.first }.sorted())
    }
}
