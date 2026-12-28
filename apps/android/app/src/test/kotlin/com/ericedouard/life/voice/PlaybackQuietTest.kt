package com.ericedouard.life.voice

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Ported case by case from `apps/ios/Kit/Tests/AudioPipelineTests/PlaybackQuietTests.swift`, plus Android BT class and piece splitting. */
class PlaybackQuietTest {
    private class TestDeadlineClock {
        private val lock = Any()
        private var currentMs = 0L
        private val sleepers = linkedMapOf<Long, Pair<Long, CompletableDeferred<Unit>>>()
        private var nextId = 1L

        val nowMs: () -> Long = { synchronized(lock) { currentMs } }

        val sleepMs: suspend (Long) -> Unit = { durationMs ->
            val deferred = CompletableDeferred<Unit>()
            val id = synchronized(lock) {
                if (durationMs <= 0L) {
                    null
                } else {
                    val key = nextId++
                    sleepers[key] = (currentMs + durationMs) to deferred
                    key
                }
            }
            if (id != null) {
                try {
                    deferred.await()
                } catch (e: CancellationException) {
                    synchronized(lock) { sleepers.remove(id) }
                    throw e
                }
            }
        }

        fun advanceBy(durationMs: Long) {
            val ready = synchronized(lock) {
                currentMs += durationMs
                val due = sleepers.entries.filter { it.value.first <= currentMs }
                due.forEach { sleepers.remove(it.key) }
                due.map { it.value.second }
            }
            ready.forEach { it.complete(Unit) }
        }
    }

    private fun at(seconds: Long): Long = 1_790_000_000_000L + seconds * 1_000L

    @Test fun onlyRoutesIntoTheRoomCountAsOutLoud() {
        assertTrue(PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.SPEAKER, name = "Speaker"))))
        assertTrue(PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.AIRPLAY, name = "Living Room"))))
        assertTrue(PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.HDMI, name = "TV"))))
        assertTrue(PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.LINE_OUT, name = "Line Out"))))
        assertTrue(PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.CAR_AUDIO, name = "Android Auto"))))
        assertTrue(PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.BLUETOOTH_A2DP, bluetoothClass = 0x0414, name = "JBL Flip 6"))))
        // Unknown class or missing BLUETOOTH_CONNECT permission counts as out loud.
        assertTrue(PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.BLUETOOTH_A2DP, bluetoothClass = null, name = "Unknown BT"))))
        assertTrue(PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.BLUETOOTH_LE, bluetoothClass = null, name = "LE Speaker"))))
        assertTrue("any output out loud", PlaybackQuiet.isOutLoud(listOf(
            OutputPort(OutputPort.Kind.HEADPHONES, name = "Headphones"),
            OutputPort(OutputPort.Kind.AIRPLAY, name = "Kitchen"),
        )))
        assertFalse(PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.BLUETOOTH_A2DP, bluetoothClass = PlaybackQuiet.BT_HEADPHONES, name = "Headphones"))))
        assertFalse(PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.BLUETOOTH_A2DP, bluetoothClass = PlaybackQuiet.BT_WEARABLE_HEADSET, name = "Earbuds"))))
        assertFalse(PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.BLUETOOTH_LE, bluetoothClass = PlaybackQuiet.BT_HEADPHONES, name = "LE Headphones"))))
        assertFalse(PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.HEADPHONES, name = "Headphones"))))
        assertFalse("a call headset", PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.HEADSET, name = "Car kit"))))
        assertFalse(PlaybackQuiet.isOutLoud(listOf(OutputPort(OutputPort.Kind.EARPIECE, name = "Receiver"))))
        assertFalse(PlaybackQuiet.isOutLoud(emptyList()))
    }

    @Test fun clipFollowsElapsedTimeAndPhonePacketsWithoutCoveringTheClockGap() {
        val quiet = PlaybackQuiet()
        quiet.update(true, true, false, at(100), tick = 0)
        val jump = 6 * 3600L
        val renewed = quiet.update(true, true, false, at(115 + jump), tick = 15_000)!!
        assertEquals(listOf(QuietSpan(at(98), at(145)), QuietSpan(at(98 + jump), at(145 + jump))), renewed.spans)
        val closed = quiet.update(false, false, false, at(120 + jump), tick = 20_000)!!
        assertEquals(listOf(QuietSpan(at(98), at(122)), QuietSpan(at(98 + jump), at(122 + jump))), closed.spans)

        // Eight seconds back during a twenty-second clip. The padded intervals overlap.
        assertEquals(listOf(QuietSpan(at(90), at(122))), quietSpans(at(100), 20_000, at(112), true))
        // With four seconds of audio the two padded intervals just touch.
        assertEquals(listOf(QuietSpan(at(90), at(106))), quietSpans(at(100), 4_000, at(96), true))
    }

    @Test fun aSpanOpensOutLoudGrowsWhilePlayingAndClosesPadded() {
        val quiet = PlaybackQuiet()
        val idle = quiet.update(outLoud = false, isPlaying = true, isSpeaking = false, atMs = at(0))
        assertNull("paused or in headphones: nothing", idle)
        val opened = quiet.update(outLoud = true, isPlaying = true, isSpeaking = false, atMs = at(10))
        assertNotNull(opened)
        assertEquals(PlaybackQuiet.Change.Opened, opened!!.change)
        assertEquals("padded before, stored ahead past the next refresh", QuietSpan(at(8), at(40)), opened.span)
        val early = quiet.update(outLoud = true, isPlaying = true, isSpeaking = false, atMs = at(20))
        assertNull("too soon to store again", early)
        val extended = quiet.update(outLoud = true, isPlaying = true, isSpeaking = false, atMs = at(25))
        assertNotNull(extended)
        assertEquals(PlaybackQuiet.Change.Extended, extended!!.change)
        assertEquals("same start, so it replaces the stored one", QuietSpan(at(8), at(55)), extended.span)
        val closed = quiet.update(outLoud = false, isPlaying = true, isSpeaking = false, atMs = at(50))
        assertNotNull(closed)
        assertEquals(PlaybackQuiet.Change.Closed, closed!!.change)
        assertEquals(QuietSpan(at(8), at(52)), closed.span)
        assertNull(quiet.update(outLoud = false, isPlaying = true, isSpeaking = false, atMs = at(60)))
        // Out loud again: a new span.
        val reopened = quiet.update(outLoud = true, isPlaying = true, isSpeaking = false, atMs = at(90))
        assertEquals(at(88), reopened?.span?.startMs)
    }

    @Test fun aSpokenPhraseKeepsOneQuietSpanAcrossRouteChanges() {
        val quiet = PlaybackQuiet()
        val start = quiet.update(outLoud = false, isPlaying = false, isSpeaking = true, atMs = at(1))
        assertEquals(PlaybackQuiet.Change.Opened, start?.change)
        assertEquals(QuietSpan(at(-1), at(31)), start?.span)
        assertNull(quiet.update(outLoud = true, isPlaying = false, isSpeaking = true, atMs = at(2)))
        assertNull(quiet.update(outLoud = false, isPlaying = false, isSpeaking = true, atMs = at(3)))
        val end = quiet.update(outLoud = true, isPlaying = false, isSpeaking = false, atMs = at(4))
        assertEquals(PlaybackQuiet.Change.Closed, end?.change)
        assertEquals(QuietSpan(at(-1), at(6)), end?.span)
    }

    @Test fun speechStopsWhileItsQuietRenewalIsStillWaiting() = runBlocking {
        val clock = TestDeadlineClock()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val deadline = SpeechDeadline(scope, clock.nowMs, clock.sleepMs)
        try {
            val start = clock.nowMs()
            val savedEnd = start + 3_000L
            val stopAt = start + PlaybackQuiet.speechMillisRemaining(untilMs = at(30), atMs = at(27))
            var stoppedAt: Long? = null
            var speaking = false
            assertFalse(deadline.canSpeak)
            clock.advanceBy(50L)
            deadline.saved(stopAt) {
                speaking = false
                stoppedAt = clock.nowMs()
            }
            speaking = deadline.canSpeak
            assertTrue(speaking)
            // Yield so the deadline coroutine registers its sleeper before advancing the fake clock.
            repeat(5) { yield() }

            val renewal = CompletableDeferred<Long>()
            val save = launch {
                val end = renewal.await()
                deadline.saved(end) { speaking = false }
            }

            clock.advanceBy((stopAt - clock.nowMs()) + 100L)
            repeat(10) { yield() }
            assertFalse(speaking)
            val stopped = stoppedAt
            assertNotNull(stopped)
            assertTrue(stopped!! < savedEnd)

            renewal.complete(savedEnd + 30_000L)
            save.join()
            assertFalse("a late renewal cannot revive the phrase", deadline.canSpeak)
        } finally {
            deadline.cancel()
            scope.cancel()
        }
    }

    @Test fun expiredInitialReservationCannotBeRevivedByLateRenewal() = runBlocking {
        val clock = TestDeadlineClock()
        val scope = CoroutineScope(Dispatchers.Unconfined + SupervisorJob())
        val deadline = SpeechDeadline(scope, clock.nowMs, clock.sleepMs)
        try {
            val expiredAt = clock.nowMs() + 1_000L
            var stopCount = 0
            clock.advanceBy(2_000L)
            deadline.saved(expiredAt) { stopCount += 1 }
            assertEquals(1, stopCount)
            assertFalse(deadline.canSpeak)
            deadline.saved(clock.nowMs() + 30_000L) { stopCount += 1 }
            assertEquals(2, stopCount)
            assertFalse("a late renewal cannot revive an already-expired initial save", deadline.canSpeak)
        } finally {
            deadline.cancel()
            scope.cancel()
        }
    }

    @Test fun piecesSplitAtTenMinutesAndIdempotentIds() {
        val short = QuietSpan(at(0), at(30))
        assertEquals(listOf(short), PlaybackQuiet.pieces(short))

        val twentyFiveMinutes = QuietSpan(at(0), at(25 * 60))
        val pieces = PlaybackQuiet.pieces(twentyFiveMinutes)
        assertEquals(3, pieces.size)
        assertEquals(QuietSpan(at(0), at(10 * 60)), pieces[0])
        assertEquals(QuietSpan(at(10 * 60), at(20 * 60)), pieces[1])
        assertEquals(QuietSpan(at(20 * 60), at(25 * 60)), pieces[2])

        assertEquals(emptyList<QuietSpan>(), PlaybackQuiet.pieces(QuietSpan(at(10), at(10))))
        assertEquals(emptyList<QuietSpan>(), PlaybackQuiet.pieces(QuietSpan(at(20), at(10))))

        val id1 = PlaybackQuiet.pieceId("scope-a", pieces[0])
        val id2 = PlaybackQuiet.pieceId("scope-a", pieces[0])
        val idOtherPiece = PlaybackQuiet.pieceId("scope-a", pieces[1])
        val idOtherScope = PlaybackQuiet.pieceId("scope-b", pieces[0])
        assertEquals(id1, id2)
        assertNotEquals(id1, idOtherPiece)
        assertNotEquals(id1, idOtherScope)
        // Valid UUID format accepted by POST /quiet-ranges.
        assertEquals(id1, java.util.UUID.fromString(id1).toString())
    }
}
