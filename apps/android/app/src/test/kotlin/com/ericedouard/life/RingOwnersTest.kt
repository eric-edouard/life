package com.ericedouard.life

import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.pendant.PendantStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** C57: an interrupted drain frees nothing on custody firmware, so its records come again under whatever pairing is held
 * then. They stay with the computer they were first stored for. */
class RingOwnersTest {
    @get:Rule val folder = TemporaryFolder()
    private val store = PendantStore(FakePreferences())
    private val outbox by lazy { Outbox(folder.root) }

    /** One drain as `OmiDrain` runs it, of the ring's records from `read` up to `write`, ended before its ADVANCE. */
    private fun drain(computer: String?, write: Long, read: Long = 0, ringId: Long = 7) =
        drainedRun(OmiRingInfo(read, write, 1000, 0, OmiCustody(-1, 1, ringId)), computer, store, outbox).apply {
            add((read until write).map { it to record(it.toInt()) })
            flush()
        }

    /** The ring numbers waiting for `computer`, each once. */
    private fun seqs(computer: String) =
        outbox.files(computer).flatMap { Outbox.records(it).map { (page, _) -> Band.seq(page) }.toList() }.toSortedSet().toList()

    @Test fun recordsReadAgainAfterANewPairingStayWithTheFirstComputer() {
        drain("a", write = 5)
        val again = drain("b", write = 8)
        assertEquals(listOf(5L, 6L, 7L), seqs("b"))
        assertEquals((0L..4).toList(), seqs("a"))
        // None was skipped: the whole read may be freed.
        assertEquals(8L, again.advanceTo)
        assertEquals(8, again.stored)
    }

    @Test fun recordsDrainedUnpairedWaitForHisWordWhenReadAgain() {
        drain(null, write = 5)
        drain("b", write = 8)
        assertEquals(listOf(5L, 6L, 7L), seqs("b"))
        assertEquals(10L, outbox.waiting("b").unclaimed)
    }

    /** A phone from before this kept `lastSeq` and no owner. */
    @Test fun recordsStoredBeforeTheUpdateAreNoOnes() {
        store.newLife(7)
        store.lastSeq = 4
        drain("b", write = 6)
        assertEquals(listOf(5L), seqs("b"))
        assertEquals(5L, outbox.waiting("b").unclaimed)
    }

    @Test fun threeComputersEachKeepTheirOwn() {
        drain("a", write = 3)
        drain("b", write = 5)
        drain("c", write = 7)
        drain("a", write = 9)
        assertEquals(listOf(0L, 1L, 2L, 7L, 8L), seqs("a"))
        assertEquals(listOf(3L, 4L), seqs("b"))
        assertEquals(listOf(5L, 6L), seqs("c"))
    }

    @Test fun aNewPairingWithNothingNewBetweenKeepsTheFirstOwner() {
        drain("a", write = 3)
        drain("b", write = 3)
        drain("c", write = 4)
        assertEquals(emptyList<Long>(), seqs("b"))
        assertEquals(listOf(3L), seqs("c"))
    }

    @Test fun whatTheRingFreedOrClearedIsForgotten() {
        drain("a", write = 5)
        drain("b", write = 8, read = 5)
        assertEquals(RingOwners(current = "b"), store.ringOwners)
        drain("c", write = 10, read = 5)
        // Cleared: its numbers start again, and none of them is a former computer's.
        drain("c", write = 2, ringId = 8)
        assertEquals(RingOwners(current = "c"), store.ringOwners)
        assertEquals(listOf(0L, 1L, 8L, 9L), seqs("c"))
    }

    @Test fun aPairingDuringADrainLeavesItsRecordsWithTheComputerItBeganFor() {
        val info = OmiRingInfo(0, 6, 1000, 0, OmiCustody(-1, 1, 7))
        val run = drainedRun(info, "a", store, outbox)
        run.add(listOf(0L to record(0), 1L to record(1)))
        run.flush()
        // He pairs with "b" here; the drain goes on, and its upload asks for b's files.
        run.add(listOf(2L to record(2)))
        run.flush()
        assertEquals(emptyList<Long>(), seqs("b"))
        drain("b", write = 6)
        assertEquals(listOf(3L, 4L, 5L), seqs("b"))
    }

    @Test fun aRecordWhoseAppendFailedStaysWithTheComputerItWasReadFor() {
        drain("a", write = 2)
        val dir = folder.root.resolve("outbox")
        val run = drainedRun(OmiRingInfo(0, 4, 1000, 0, OmiCustody(-1, 1, 7)), "a", store, outbox)
        dir.renameTo(folder.root.resolve("away"))
        run.add(listOf(2L to record(2)))
        assertThrows(Exception::class.java) { run.flush() }
        folder.root.resolve("away").renameTo(dir)
        drain("b", write = 4)
        assertEquals(listOf(3L), seqs("b"))
        assertEquals(listOf(0L, 1L, 2L), seqs("a"))
    }

    @Test fun hisWordCoversWhatTheOmiStillHolds() {
        drain(null, write = 2)
        drain("a", write = 4)
        val unlinked = { computer: String? -> computer == null }
        assertEquals(listOf("b", "a"), store.ringOwners.claimed("b", unlinked).let { listOf(it.of(0), it.of(3)) })
        val another = { computer: String? -> computer != null }
        assertEquals(listOf(null, "b"), store.ringOwners.claimed("b", another).let { listOf(it.of(0), it.of(3)) })
    }

    /** A new pairing between two reads must not join one computer's address with another's token. */
    @Test fun aPairingIsReadWhole() {
        val prefs = FakePreferences()
        val pairings = PairingStore(prefs)
        val home = Pairing("https://home.example", "home-token")
        pairings.pairing = home
        prefs.afterRead = {
            prefs.afterRead = {}
            pairings.pairing = Pairing("https://work.example", "work-token")
        }
        assertEquals(home, pairings.pairing)
    }
}
