package com.ericedouard.life.push

import com.ericedouard.life.heylife.HeyLifeEnd
import com.ericedouard.life.heylife.HeyLifeState
import com.ericedouard.life.settings.agents.AgentWork
import java.time.Instant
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

    @Test fun askPhasesMapToProgressChipDeepLinkAndStopAction() {
        val base = HeyLifeState(id = "ask-birch", wakeStartMs = 1_000L, wakeEndMs = 1_500L, joinsUntilMs = 16_500L)

        val listening = LiveNotificationSnapshot.fromAsk("pair-1", base, 1_500L, 2_000L, stopAskKey = "key-1")
        assertEquals("Listening", listening.title)
        assertEquals("Listen", listening.shortChip)
        assertTrue(listening.isOngoing && !listening.isStale)
        assertEquals("key-1", listening.stopAskKey)
        assertEquals("life://open?screen=thread", listening.deepLink)

        val transcribing = LiveNotificationSnapshot.fromAsk(
            "pair-1",
            base.copy(phase = HeyLifeState.Phase.Transcribing, words = "Check Cedar invoice"),
            2_000L,
            3_000L,
            stopAskKey = "key-1",
        )
        assertEquals("Writing it down", transcribing.title)
        assertEquals("Check Cedar invoice", transcribing.body)
        assertEquals(40, transcribing.progress)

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

        val answered = LiveNotificationSnapshot.fromAsk(
            "pair-1",
            base.copy(phase = HeyLifeState.Phase.Answered(42, "Invoice is paid.")),
            4_000L,
            5_000L,
            stopAskKey = "key-1",
        )
        assertEquals("Life answered", answered.title)
        assertEquals("Invoice is paid.", answered.body)
        assertEquals(100, answered.progress)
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

    @Test fun agentWorkMapsSingleAndMultipleRunningTurns() {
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
        assertEquals("life://open?screen=agent-work", snap.deepLink)
        assertTrue(snap.isOngoing && !snap.isStale)
    }

    @Test fun stalenessDismissalSuppressionAndPairingReset() {
        var now = 1_000L
        val sink = RecordingSink()
        val controller = LiveNotificationController(sink, nowMs = { now })
        val ask1 = LiveNotificationSnapshot.fromAsk(
            "pair-birch",
            HeyLifeState(id = "ask-1", wakeStartMs = 1_000L, wakeEndMs = 1_500L, joinsUntilMs = 16_500L),
            lastUpdatedMs = 1_000L,
            nowMs = 1_000L,
        )

        // Unpaired ignores publishes.
        assertFalse(controller.publish(ask1))
        assertTrue(sink.shown.isEmpty())

        controller.onPairingChanged("pair-birch")
        assertTrue(controller.publish(ask1))
        assertEquals(1, sink.shown.size)

        // Staleness timeout marks the notification stale honestly.
        now = 1_000L + LiveNotificationSnapshot.STALE_AFTER_MS
        assertTrue(controller.checkStale(now))
        assertTrue(controller.current!!.isStale)
        assertFalse(controller.current!!.isOngoing)
        assertEquals("Stale", controller.current!!.shortChip)

        // Swipe-away keeps the same ask dismissed across repeated polls.
        controller.markDismissed("pair-birch", "ask-1")
        assertNull(controller.current)
        assertFalse(controller.publish(ask1))

        // A new ask shows again normally.
        val ask2 = ask1.copy(id = "ask-2")
        assertTrue(controller.publish(ask2))
        assertNotNull(controller.current)

        // Wrong pairing snapshot is rejected.
        assertFalse(controller.publish(ask2.copy(id = "ask-3", pairingId = "pair-other")))

        // Unpair clears state and cancels the notification immediately.
        val cancelsBefore = sink.cancels
        controller.onPairingChanged(null)
        assertNull(controller.current)
        assertEquals(cancelsBefore + 1, sink.cancels)
    }

    @Test fun notificationCopyHasNoEmOrEnDashes() {
        val base = HeyLifeState(id = "ask-dash", wakeStartMs = 0L, wakeEndMs = 500L, joinsUntilMs = 15_500L)
        val snaps = listOf(
            LiveNotificationSnapshot.fromAsk("p", base, 0L, 100L),
            LiveNotificationSnapshot.fromAsk("p", base, 0L, LiveNotificationSnapshot.STALE_AFTER_MS + 1L),
            LiveNotificationSnapshot.fromAsk("p", base.copy(phase = HeyLifeState.Phase.Transcribing), 0L, 100L),
            LiveNotificationSnapshot.fromAsk("p", base.copy(phase = HeyLifeState.Phase.Answering(1)), 0L, 100L),
            LiveNotificationSnapshot.fromAsk("p", base.copy(phase = HeyLifeState.Phase.Answered(1)), 0L, 100L),
            LiveNotificationSnapshot.fromAsk("p", base.copy(phase = HeyLifeState.Phase.Ended(HeyLifeEnd.NoNews)), 0L, 100L),
        )
        for (snap in snaps) {
            assertFalse("${snap.title} must not have em/en dash", snap.title.contains('—') || snap.title.contains('–'))
            assertFalse("${snap.body} must not have em/en dash", snap.body.contains('—') || snap.body.contains('–'))
            assertTrue("${snap.shortChip} must be <= 7 chars", snap.shortChip.length <= 7)
        }
    }
}
