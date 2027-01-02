package com.ericedouard.life.push

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.connector.PressWording
import com.ericedouard.life.spokenask.HeyLifeEnd
import com.ericedouard.life.spokenask.SpokenAskState
import com.ericedouard.life.spokenask.HeyLifeWait
import com.ericedouard.life.location.LocationSwitch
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

    @Test fun ongoingPressEndsAtTheSharedReply() {
        val sink = RecordingSink()
        val press = entry(4).copy(pressId = "button", replyEntry = 3, answer = "")
        val now = press.at.toEpochMilli()
        val controller = LiveNotificationController(sink, nowMs = { now })
        controller.onPairingChanged("p")
        controller.syncEntries("p", listOf(entry(3), press), now)
        assertTrue(sink.shown.last().isOngoing)
        val running = listOf(com.ericedouard.life.thread.Handed(running = true))
        controller.syncEntries("p", listOf(entry(3, answer = "done").copy(handed = running), press), now + 200_000)
        assertTrue(sink.shown.last().isOngoing)
        controller.syncEntries("p", listOf(entry(3, answer = "done"), press.copy(handed = running)), now)
        assertTrue(sink.shown.last().isOngoing)
        controller.syncEntries("p", listOf(entry(3, answer = "done"), press), now)
        assertFalse(sink.shown.last().isOngoing)
        assertEquals("Life answered", sink.shown.last().title)
    }

    @Test fun pressWithAnEntryUsesPressWordingAndStopsShowingWithoutAnotherRead() {
        val sink = RecordingSink()
        val press = entry(4).copy(pressId = "button")
        val now = press.at.toEpochMilli()
        val controller = LiveNotificationController(sink, nowMs = { now }, staleAfterMs = 100)
        controller.onPairingChanged("p")
        controller.syncEntries("p", listOf(press), now)
        assertEquals(PressWording.PRESSED, sink.shown.last().title)
        assertEquals(PressWording.WORKING, sink.shown.last().body)
        assertEquals(PressWording.PRESSED_CHIP, sink.shown.last().shortChip)
        assertFalse(sink.shown.last().toString().contains("On it"))
        assertTrue(sink.shown.last().timeoutAfterMs > 0)
        assertTrue(controller.checkStale(now + 100))
        assertFalse(sink.shown.last().isOngoing)
        assertFalse(sink.shown.last().body.contains("On it"))
    }

    @Test fun askPhasesMapToProgressChipDeepLinkStopAndAnsweringStaleness() {
        val base = SpokenAskState(id = "ask-birch", wakeStartMs = 1_000L, wakeEndMs = 1_500L, joinsUntilMs = 16_500L)

        val listening = LiveNotificationSnapshot.fromAsk("pair-1", base, 1_500L, 2_000L, stopAskKey = "key-1")
        assertEquals("Listening", listening.title)
        assertEquals("Listen", listening.shortChip)
        assertTrue(listening.isOngoing && !listening.isStale)
        assertEquals("key-1", listening.stopAskKey)
        assertEquals("life://open?screen=thread", listening.deepLink)

        val answering = LiveNotificationSnapshot.fromAsk(
            "pair-1",
            base.copy(phase = SpokenAskState.Phase.Answering(42, "Reading notes")),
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
            base.copy(phase = SpokenAskState.Phase.Answering(42, "Reading notes")),
            3_000L,
            3_000L + LiveNotificationSnapshot.STALE_AFTER_MS,
            stopAskKey = "key-1",
        )
        assertTrue(staleAnswering.isStale)
        assertFalse(staleAnswering.isOngoing)
        assertNull(staleAnswering.stopAskKey)

        val answered = LiveNotificationSnapshot.fromAsk(
            "pair-1",
            base.copy(phase = SpokenAskState.Phase.Answered(42, "Invoice is paid.")),
            4_000L,
            5_000L,
            stopAskKey = "key-1",
        )
        assertFalse(answered.isOngoing)
        assertNull(answered.stopAskKey)
        assertEquals(LiveNotificationSnapshot.ANSWERED_TIMEOUT_MS, answered.timeoutAfterMs)

        val ended = LiveNotificationSnapshot.fromAsk(
            "pair-1",
            base.copy(phase = SpokenAskState.Phase.Ended(HeyLifeEnd.TranscriptionOff)),
            5_000L,
            6_000L,
        )
        assertFalse(ended.isOngoing)
        assertEquals("Ended", ended.shortChip)
        assertEquals("Couldn’t finish", ended.title)

        val spokenCancelled = LiveNotificationSnapshot.fromAsk(
            "pair-1",
            base.copy(phase = SpokenAskState.Phase.Ended(HeyLifeEnd.SpokenCancelled)),
            5_000L,
            6_000L,
        )
        assertEquals("Hey Life", spokenCancelled.title)
        assertEquals("Hey Life was heard, but you cancelled it.", spokenCancelled.body)

        val calmEntry = LiveNotificationSnapshot.fromEntry(
            "pair-1",
            entry(21, words = "", error = "Hey Life was heard, with no request for Life."),
            6_000L,
        )
        assertEquals("Hey Life", calmEntry.title)
        assertEquals("Hey Life was heard, with no request for Life.", calmEntry.body)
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
                SpokenAskState(id = "ask-timer", wakeStartMs = 1_000L, wakeEndMs = 1_500L, joinsUntilMs = 16_500L),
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
            SpokenAskState(id = "ask-1", wakeStartMs = 1_000L, wakeEndMs = 1_500L, joinsUntilMs = 16_500L),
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

    @Test fun dismissCurrentCancelsActiveWithoutClearingPersistedDismissals() {
        val store = MemoryDismissedStore()
        val sink = RecordingSink()
        val controller = LiveNotificationController(sink, dismissedStore = store)
        val ask1 = LiveNotificationSnapshot.fromAsk(
            "pair-birch",
            SpokenAskState(id = "ask-dismissed", wakeStartMs = 1_000L, wakeEndMs = 1_500L, joinsUntilMs = 16_500L),
            lastUpdatedMs = 1_000L,
            nowMs = 1_000L,
        )
        val ask2 = LiveNotificationSnapshot.fromAsk(
            "pair-birch",
            SpokenAskState(id = "ask-active", wakeStartMs = 2_000L, wakeEndMs = 2_500L, joinsUntilMs = 17_500L),
            lastUpdatedMs = 2_000L,
            nowMs = 2_000L,
        )
        controller.onPairingChanged("pair-birch")
        assertTrue(controller.publish(ask1))
        controller.markDismissed("pair-birch", "ask-dismissed")
        assertTrue(controller.publish(ask2))
        val cancelsBefore = sink.cancels

        controller.dismissCurrent()
        assertNull(controller.current)
        assertEquals(cancelsBefore + 1, sink.cancels)
        // Persisted dismissed id survives Stop/dismissCurrent.
        assertEquals(listOf("ask-dismissed"), store.ids)
        assertFalse(controller.publish(ask1))
    }

    @Test fun fromAskPublishesActiveAndTransitionsToAnswered() {
        val sink = RecordingSink()
        val controller = LiveNotificationController(sink)
        controller.onPairingChanged("pair-live")
        val ask = SpokenAskState(id = "ask-live", wakeStartMs = 1_000L, wakeEndMs = 1_500L, joinsUntilMs = 16_500L)
        assertTrue(controller.publish(LiveNotificationSnapshot.fromAsk("pair-live", ask, 1_500L, 1_600L)))
        assertEquals("Listening", controller.current?.title)
        assertTrue(controller.current!!.isOngoing)

        val transcribing = ask.copy(phase = SpokenAskState.Phase.Transcribing, words = "Where is my umbrella")
        assertTrue(controller.publish(LiveNotificationSnapshot.fromAsk("pair-live", transcribing, 2_000L, 2_100L)))
        assertEquals("Writing it down", controller.current?.title)
        val waiting = transcribing.copy(waitingOn = HeyLifeWait.Recording)
        assertTrue(controller.publish(LiveNotificationSnapshot.fromAsk("pair-live", waiting, 2_200L, 2_300L)))
        assertEquals("Waiting for the recording…", controller.current?.title)
        assertEquals("Waiting", controller.current?.shortChip)
        assertTrue(HeyLifeWait.entries.all { it.compact.length <= 7 })

        // His words wait for his tap: it says why, can be swiped off, and never goes stale.
        val needsSend = waiting.copy(waitingOn = HeyLifeWait.NeedsSend, waitLine = "Couldn’t confirm your voice.")
        assertTrue(controller.publish(LiveNotificationSnapshot.fromAsk("pair-live", needsSend, 2_300L, 900_000L)))
        assertEquals("Couldn’t confirm your voice.", controller.current?.title)
        assertEquals("Where is my umbrella", controller.current?.body)
        assertFalse(controller.current!!.isOngoing)

        val answering = ask.copy(phase = SpokenAskState.Phase.Answering(42, "Looking it up"))
        assertTrue(controller.publish(LiveNotificationSnapshot.fromAsk("pair-live", answering, 3_000L, 3_100L)))
        assertEquals("On it", controller.current?.title)
        assertTrue(controller.current!!.isOngoing)
        // Having waited for his tap never blocks the answer.
        val answered = ask.copy(phase = SpokenAskState.Phase.Answered(42, "By the door."))
        assertTrue(controller.publish(LiveNotificationSnapshot.fromAsk("pair-live", answered, 4_000L, 4_100L)))
        assertEquals("Life answered", controller.current?.title)
    }

    @Test fun locationSwitchDefaultsOnClearsOnOffAndKeepsTheChoice() {
        val prefs = FakePreferences()
        val sw = LocationSwitch(prefs)
        assertTrue(sw.isEnabled.value)

        var cleared = 0
        sw.set(false) { cleared++ }
        assertFalse(sw.isEnabled.value)
        assertEquals(1, cleared)
        assertFalse(LocationSwitch(prefs).isEnabled.value)

        sw.set(true) { cleared++ }
        assertTrue(sw.isEnabled.value)
        assertEquals(1, cleared)

        sw.set(false)
        assertFalse(sw.isEnabled.value)
        assertFalse(LocationSwitch(prefs).isEnabled.value)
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
