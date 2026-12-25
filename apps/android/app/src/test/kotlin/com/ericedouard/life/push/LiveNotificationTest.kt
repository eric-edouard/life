package com.ericedouard.life.push

import com.ericedouard.life.heylife.HeyLifeEnd
import com.ericedouard.life.heylife.HeyLifeState
import com.ericedouard.life.settings.agents.AgentWork
import com.ericedouard.life.thread.WireEntry
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM unit tests for Order P3 live notifications (`C124`–`C131`, `A037`). */
class LiveNotificationTest {
    private class RecordingSink : LiveNotificationSink {
        val shown = mutableListOf<LiveNotificationSnapshot>()
        var cancels = 0
        override fun show(snapshot: LiveNotificationSnapshot) {
            shown += snapshot
        }
        override fun cancel() {
            cancels++
        }
    }

    private class MemoryDismissedStore : LiveDismissedStore {
        var pairingId: String? = null
        var ids: List<String> = emptyList()
        override fun load(pairingId: String): List<String> = if (this.pairingId == pairingId) ids else emptyList()
        override fun save(pairingId: String, ids: List<String>) {
            this.pairingId = pairingId
            this.ids = ids
        }
        override fun clear() {
            pairingId = null
            ids = emptyList()
        }
    }

    private fun entry(
        id: Int,
        words: String = "Check Cedar",
        answer: String? = null,
        error: String? = null,
        askKey: String? = "ask-$id",
    ) = WireEntry(
        id = id,
        at = Instant.parse("2026-12-25T10:00:00Z"),
        words = words,
        answer = answer,
        error = error,
        askKey = askKey,
    )

    @Test fun askPhasesMapToProgressChipDeepLinkStopAndAnsweringStaleness() {
        val base = HeyLifeState(id = "ask-birch", wakeStartMs = 1_000L, wakeEndMs = 1_500L, joinsUntilMs = 16_500L)

        val listening = LiveNotificationSnapshot.fromAsk("pair-1", base, 1_500L, 2_000L, stopAskKey = "key-1")
        assertEquals("Listening", listening.title)
        assertEquals("Listen", listening.shortChip)
        assertTrue(listening.isOngoing && !listening.isStale)
        assertEquals("key-1", listening.stopAskKey)
        assertEquals("life://open?screen=thread", listening.deepLink)

        val answering = LiveNotificationSnapshot.fromAsk(
            "pair-1",
            base.copy(phase = HeyLifeState.Phase.Answering(42, "Reading notes")),
            3_000L,
            4_000L,
            stopAskKey = "key-1",
        )
        assertEquals("On it", answering.title)
        assertEquals("Reading notes", answering.body)
        assertEquals("life://open?screen=entry/42", answering.deepLink)
        assertEquals("key-1", answering.stopAskKey)

        // Phase.Answering also transitions to stale after STALE_AFTER_MS.
        val staleAnswering = LiveNotificationSnapshot.fromAsk(
            "pair-1",
            base.copy(phase = HeyLifeState.Phase.Answering(42, "Reading notes")),
            3_000L,
            3_000L + LiveNotificationSnapshot.STALE_AFTER_MS,
            stopAskKey = "key-1",
        )
        assertTrue(staleAnswering.isStale)
        assertFalse(staleAnswering.isOngoing)
        assertNull(staleAnswering.stopAskKey)

        val answered = LiveNotificationSnapshot.fromAsk(
            "pair-1",
            base.copy(phase = HeyLifeState.Phase.Answered(42, "Invoice is paid.")),
            4_000L,
            5_000L,
            stopAskKey = "key-1",
        )
        assertFalse(answered.isOngoing)
        assertNull(answered.stopAskKey)
        assertEquals(LiveNotificationSnapshot.ANSWERED_TIMEOUT_MS, answered.timeoutAfterMs)

        val ended = LiveNotificationSnapshot.fromAsk(
            "pair-1",
            base.copy(phase = HeyLifeState.Phase.Ended(HeyLifeEnd.TranscriptionOff)),
            5_000L,
            6_000L,
        )
        assertFalse(ended.isOngoing)
        assertEquals("Ended", ended.shortChip)
    }

    @Test fun syncEntriesUsesNewestUnsettledSkipsTerminalRepostAndClearsVanished() {
        val sink = RecordingSink()
        val controller = LiveNotificationController(sink, nowMs = { 10_000L })
        controller.onPairingChanged("pair-1")

        // Picks newest unsettled entry (id 12 over id 11).
        controller.syncEntries("pair-1", listOf(entry(11), entry(12, words = "Newest ask")))
        assertEquals("entry:12", controller.current?.id)
        assertEquals("Newest ask", controller.current?.body)

        // Stop failure updates the same live notification instead of creating a duplicate.
        controller.showActionFailed("Couldn’t stop right now.")
        assertEquals("entry:12", controller.current?.id)
        assertEquals("Couldn’t stop right now.", controller.current?.body)

        // Settled transition posts once; subsequent polls do NOT re-post terminal state.
        val settled = entry(12, answer = "Done.")
        controller.syncEntries("pair-1", listOf(entry(10, answer = "Old"), settled))
        val afterFirstSettle = sink.shown.size
        controller.syncEntries("pair-1", listOf(entry(10, answer = "Old"), settled))
        assertEquals(afterFirstSettle, sink.shown.size)

        // Active entry vanishing from entries clears the live notification.
        controller.syncEntries("pair-1", listOf(entry(15, words = "Active")))
        assertEquals("entry:15", controller.current?.id)
        val cancelsBefore = sink.cancels
        controller.syncEntries("pair-1", listOf(entry(10, answer = "Old")))
        assertNull(controller.current)
        assertEquals(cancelsBefore + 1, sink.cancels)

        // Long error strings are clipped cleanly.
        val longError = "Failed: " + "x".repeat(250)
        val errSnap = LiveNotificationSnapshot.fromEntry("pair-1", entry(20, error = longError), 10_000L)
        assertTrue(errSnap.body.length <= LiveNotificationSnapshot.ERROR_CLIP_LIMIT)
        assertTrue(errSnap.body.endsWith("…"))
    }

    @Test fun activeStalenessTimerFiresAutomatically() = runBlocking {
        var now = 1_000L
        val sink = RecordingSink()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val controller = LiveNotificationController(
                sink = sink,
                nowMs = { now },
                scope = scope,
                staleAfterMs = 25L,
            )
            controller.onPairingChanged("pair-birch")
            val snap = LiveNotificationSnapshot.fromAsk(
                "pair-birch",
                HeyLifeState(id = "ask-timer", wakeStartMs = 1_000L, wakeEndMs = 1_500L, joinsUntilMs = 16_500L),
                lastUpdatedMs = 1_000L,
                nowMs = 1_000L,
            )
            assertTrue(controller.publish(snap))
            now = 1_050L
            delay(80L)
            assertNotNull(controller.current)
            assertTrue(controller.current!!.isStale)
            assertFalse(controller.current!!.isOngoing)
        } finally {
            scope.cancel()
        }
    }

    @Test fun dismissedIdsPersistAcrossRestartsAndClearOnUnpair() {
        val store = MemoryDismissedStore()
        val sink1 = RecordingSink()
        val c1 = LiveNotificationController(sink1, dismissedStore = store)
        val ask1 = LiveNotificationSnapshot.fromAsk(
            "pair-birch",
            HeyLifeState(id = "ask-1", wakeStartMs = 1_000L, wakeEndMs = 1_500L, joinsUntilMs = 16_500L),
            lastUpdatedMs = 1_000L,
            nowMs = 1_000L,
        )
        c1.onPairingChanged("pair-birch")
        assertTrue(c1.publish(ask1))
        c1.markDismissed("pair-birch", "ask-1")
        assertFalse(c1.publish(ask1))

        // New controller instance after restart still suppresses ask-1.
        val c2 = LiveNotificationController(RecordingSink(), dismissedStore = store)
        c2.onPairingChanged("pair-birch")
        assertFalse(c2.publish(ask1))
        assertTrue(c2.publish(ask1.copy(id = "ask-2")))

        // Unpair clears persisted dismissals so re-pairing starts fresh.
        c2.onPairingChanged(null)
        assertTrue(store.ids.isEmpty())
        c2.onPairingChanged("pair-birch")
        assertTrue(c2.publish(ask1))
    }

    @Test fun agentWorkMapsSingleAndMultipleTurnsAndCopyHasNoDashes() {
        assertNull(LiveNotificationSnapshot.fromAgentWork("pair-1", AgentWork(), 0L, 1_000L))
        val work = AgentWork(
            running = listOf(
                AgentWork.Turn(turn = 7, title = "Review Maple PR", doing = "Running checks", since = Instant.parse("2026-12-25T10:00:00Z")),
                AgentWork.Turn(turn = 8, title = "Draft Oakridge note", since = Instant.parse("2026-12-25T10:01:00Z")),
            ),
        )
        val snap = LiveNotificationSnapshot.fromAgentWork("pair-1", work, 10_000L, 12_000L)!!
        assertEquals("2 agents working", snap.title)
        assertEquals("Running checks", snap.body)
        assertEquals("Agents", snap.shortChip)
        assertTrue(snap.shortChip.length <= 7)
        assertFalse(snap.title.contains('—') || snap.title.contains('–'))
        assertFalse(snap.body.contains('—') || snap.body.contains('–'))
    }
}
