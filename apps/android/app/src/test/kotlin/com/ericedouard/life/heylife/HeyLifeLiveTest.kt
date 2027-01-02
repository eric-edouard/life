package com.ericedouard.life.heylife

import com.ericedouard.life.spokenask.*

import kotlinx.coroutines.CompletableDeferred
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

/**
 * Pure JVM unit tests for Order V5b live Hey Life coordination:
 * - Coroutine silence timer clock firing with zero incoming audio packets (and refusing below `MIN_SPOKEN_MS`)
 * - Quiet-cut `SPEECH_PADDING_MS` vs strict `closed = true` cut + `isPartlyUnconfirmed` preservation
 * - Single-attempt HTTP 503 `held` / `transcription_off` / `identity_busy` branching
 * - Unsent `×` cancel notifying the paired host with `wakeStartMs`
 * - `sendVerified` propagating `Answering` / `Answered` / `EntryEnded` + cues
 * - Thread batch-fallback reconciliation (`onThreadEntries`)
 * - Speech resuming cancelling an in-flight unclosed check
 * - Quiet-range overlap blocking auto-send & live packet loss/restart refusal
 * - Follow-up `speechStartMs` preserved without clamping to `wakeStartMs` & `showsBanner`
 */
class HeyLifeLiveTest {
    @Test fun buttonClosesListeningOnlyOnceAndReportsTheWakeDecision() = runBlocking {
        for (missed in listOf(true, false)) {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            try {
                val decisions = mutableListOf<Boolean>()
                val coordinator = HeyLifeLiveCoordinator(
                    scope = scope, pairingId = { "p" }, nowMs = { 3_000L },
                    audioWindow = { _, through ->
                        assertEquals(2_980L, through)
                        HeyLifeAudioWindow(byteArrayOf(1), 1_000L, 3_000L)
                    },
                    fetchVerified = { if (missed) HeyLifeVerified(why = "no_wake") else HeyLifeVerified(text = "tea") },
                    onClosedWake = { _, start ->
                        assertEquals(1_000L, start)
                        decisions += true
                    },
                )
                val wake = coordinator.onWake(1_000, 1_600)!!
                coordinator.finishAtButton(wake.id, 3_000)
                coordinator.finishAtButton(wake.id, 3_000)
                assertEquals(if (missed) emptyList() else listOf(true), decisions)
                if (missed) assertNull(coordinator.state.value?.sent) else assertEquals("tea", coordinator.state.value?.sent)
            } finally {
                scope.cancel()
            }
        }
    }

    @Test fun anUnansweredRecordingExpiresWithoutClosingNewSpeechOrAnotherWake() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            for (action in listOf("silent", "resumed", "replaced", "answered")) {
                var now = 1_000L
                val coord = HeyLifeLiveCoordinator(
                    scope = scope,
                    pairingId = { "p1" },
                    nowMs = { now },
                    audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 1_000L, 1_600L) },
                    fetchVerified = { HeyLifeVerified(why = "not_his") },
                )
                coord.onWake(1_000L, 1_300L)
                coord.onSpeechFrame(1_000L, true, 600L)
                // Simulate a delayed last frame, 40 ms before the recording deadline.
                now = 16_600L + 180_000L - 40L
                coord.onSpeechFrame(1_600L, false, 1_300L)
                assertEquals(HeyLifeWait.Recording, coord.state.value?.waitingOn)
                when (action) {
                    "resumed" -> coord.onSpeechFrame(3_000L, true, 600L)
                    "replaced" -> coord.onWake(now, now + 300L)
                    "answered" -> coord.onThreadEntries(
                        listOf(HeyLifeThreadUpdate(1_000L, 7, "Done", null, false, null)), "p1",
                    )
                }
                delay(100L)
                when (action) {
                    "silent" -> assertEquals(SpokenAskState.Phase.Ended(HeyLifeEnd.NoNews), coord.state.value?.phase)
                    "answered" -> assertTrue(coord.state.value?.phase is SpokenAskState.Phase.Answered)
                    else -> assertEquals(SpokenAskState.Phase.Listening, coord.state.value?.phase)
                }
            }
        } finally {
            scope.cancel()
        }
    }

    @Test fun wordsWaitThirtySecondsForTheRecordingThenForHisTap() = runBlocking {
        for (action in listOf("sent", "offline", "answered", "refused")) {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            try {
                var now = 2_000L
                var isReachable = action != "offline"
                val sent = mutableListOf<HeyLifeVerifiedSend>()
                val coord = HeyLifeLiveCoordinator(
                    scope = scope,
                    pairingId = { "p1" },
                    nowMs = { now },
                    audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 1_000L, 1_600L) },
                    fetchWords = { HeyLifeWords("Hey Life, water the ferns") },
                    fetchVerified = { HeyLifeVerified(why = "not_his") },
                    sendVerified = { send, _ ->
                        sent += send
                        if (!isReachable) error("offline")
                        HeyLifeSendOutcome.Accepted
                    },
                    livePollMs = 10L,
                    speculativeQuietMs = 0L,
                )
                coord.onWake(1_000L, 1_300L)
                coord.onSpeechFrame(1_000L, true, 600L)
                delay(60L)
                assertEquals("Hey Life, water the ferns", coord.state.value?.words)
                // The check's answer lands 100 ms short of 30 s past his last word.
                now = 1_600L + HeyLifeLiveCoordinator.RECORDING_WAIT_LIMIT_MS - 100L
                coord.onSpeechFrame(1_600L, false, 1_300L)
                assertEquals(HeyLifeWait.Recording, coord.state.value?.waitingOn)
                delay(300L)
                val waiting = coord.state.value!!
                assertEquals(HeyLifeWait.NeedsSend, waiting.waitingOn)
                assertEquals("Couldn’t confirm your voice.", waiting.waitLine)
                assertTrue(waiting.canSend)
                // Room noise never takes them back.
                coord.onSpeechFrame(40_000L, true, 600L)
                assertEquals(HeyLifeWait.NeedsSend, coord.state.value?.waitingOn)

                val refused = HeyLifeThreadUpdate(1_000L, 7, null, "Life couldn’t match your voice.", false, null)
                when (action) {
                    "answered" -> {
                        coord.onThreadEntries(listOf(HeyLifeThreadUpdate(1_000L, 7, null, null, false, null)), "p1")
                        assertEquals(SpokenAskState.Phase.Answering(7), coord.state.value?.phase)
                        assertNull(coord.state.value?.waitingOn)
                        assertFalse(coord.sendPreview())
                    }
                    "offline" -> {
                        assertTrue(coord.sendPreview())
                        assertEquals("Couldn’t reach your computer.", coord.state.value?.waitLine)
                        assertTrue(coord.state.value!!.canSend)
                        isReachable = true
                        assertTrue(coord.sendPreview())
                        assertEquals("Hey Life, water the ferns", coord.state.value?.sent)
                        assertEquals(2, sent.size)
                    }
                    else -> {
                        if (action == "refused") {
                            coord.onThreadEntries(listOf(refused), "p1")
                            assertEquals("Life couldn’t match your voice.", coord.state.value?.waitLine)
                        }
                        assertTrue(coord.sendPreview())
                        assertFalse("one tap sends once", coord.sendPreview())
                        val payload = sent.single()
                        assertEquals("Hey Life, water the ferns", payload.text)
                        assertEquals(1_000L, payload.wakeStartMs)
                        assertEquals(1_600L, payload.wroteAtMs)
                        assertTrue("manual Send tap sets byTap", payload.byTap)
                        if (action == "refused") {
                            // The same page read again never ends what he just sent.
                            coord.onThreadEntries(listOf(refused), "p1")
                            assertEquals("Hey Life, water the ferns", coord.state.value?.sent)
                            assertTrue(coord.state.value!!.isBeforeEntry)
                        }
                        coord.onThreadEntries(listOf(refused, HeyLifeThreadUpdate(1_000L, 8, "Done", null, false, null)), "p1")
                        assertEquals(SpokenAskState.Phase.Answered(8, "Done"), coord.state.value?.phase)
                    }
                }
            } finally {
                scope.cancel()
            }
        }
    }

    @Test fun silenceClockRefusesBelowMinSpokenAndFiresOnceSpokenWithPadding() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var verifyCalls = 0
            var now = 1_700L
            val cancelled = mutableListOf<Long>()
            val sent = mutableListOf<HeyLifeVerifiedSend>()
            val capturedThrough = mutableListOf<Long?>()
            val cues = mutableListOf<HeyLifeCueRouter.Output>()
            val heard = mutableListOf<String>()
            val coord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, through ->
                    capturedThrough += through
                    HeyLifeAudioWindow(byteArrayOf(1, 2, 3), 1_000L, 2_200L)
                },
                fetchVerified = {
                    verifyCalls++
                    HeyLifeVerified(text = "What is on my calendar?", isPartlyUnconfirmed = false)
                },
                onAskHeard = { heard += it },
                sendVerified = { send, _ -> sent += send; HeyLifeSendOutcome.Accepted },
                emitCue = { cues += it },
                nowMs = { now },
                cancelTurn = { _, at, _ -> cancelled += at; true },
                livePollMs = 60_000L,
                quietEndMs = 60L,
                maxListeningMs = 60_000L,
            )

            assertNotNull(coord.onWake(1_000L, 1_400L))
            // Below MIN_SPOKEN_MS (500 ms): silence clock MUST NOT fire.
            coord.onSpeechFrame(1_000L, isVoice = true, frameMs = 300L)
            assertFalse(coord.session.canEndOnSilence)
            delay(120L)
            assertEquals(0, verifyCalls)
            assertEquals(SpokenAskState.Phase.Listening, coord.state.value?.phase)

            // Cross MIN_SPOKEN_MS then send NO further frames -> clock fires with SPEECH_PADDING_MS.
            coord.onSpeechFrame(1_300L, isVoice = true, frameMs = 300L)
            assertTrue(coord.session.canEndOnSilence)
            delay(160L)
            assertEquals(1, verifyCalls)
            assertEquals(1_700L + HeyLifeLiveCoordinator.SPEECH_PADDING_MS, capturedThrough.last())
            assertEquals(1, sent.size)
            // Its screen is read once, at the wake, under the id its words go with.
            assertEquals(listOf(sent.single().askId), heard)
            assertEquals("What is on my calendar?", sent.single().text)
            assertFalse(sent.single().isClosed)
            assertEquals(1_000L, sent.single().wakeStartMs)
            assertEquals(1_000L, sent.single().speechStartMs)
            now = 301_000L
            assertTrue(coord.stopAsk(sent.single().askId))
            assertTrue(coord.flushPendingCancelsNow())
            assertEquals(listOf(2_200L), cancelled)
            assertTrue(cues.any { it == HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.WAKE) })
            assertTrue(cues.any { it == HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.SENT) })
        } finally {
            scope.cancel()
        }
    }

    @Test fun twoPreviewRequestEndClosesAskStrictlyPreservesFlagsAndBlocksResume() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var poll = 0
            val sent = mutableListOf<HeyLifeVerifiedSend>()
            val capturedThrough = mutableListOf<Long?>()
            val coord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, through ->
                    capturedThrough += through
                    when (poll) {
                        0 -> HeyLifeAudioWindow(byteArrayOf(1), 1_000L, 2_000L)
                        else -> HeyLifeAudioWindow(byteArrayOf(1, 2), 1_000L, 3_200L)
                    }
                },
                fetchWords = {
                    poll++
                    when (poll) {
                        1 -> HeyLifeWords(
                            text = "Call Ana",
                            words = listOf(HeyLifeWords.Word("Call", 0.5, 0.7), HeyLifeWords.Word("Ana", 0.7, 0.9)),
                        )
                        2 -> HeyLifeWords(
                            text = "Call Ana Hey Bob",
                            words = listOf(
                                HeyLifeWords.Word("Call", 0.5, 0.7),
                                HeyLifeWords.Word("Ana", 0.7, 0.9),
                                HeyLifeWords.Word("Hey", 1.2, 1.4),
                                HeyLifeWords.Word("Bob", 1.4, 1.8),
                            ),
                        )
                        else -> HeyLifeWords(
                            text = "Call Ana Hey Bob wait",
                            words = listOf(
                                HeyLifeWords.Word("Call", 0.5, 0.7),
                                HeyLifeWords.Word("Ana", 0.7, 0.9),
                                HeyLifeWords.Word("Hey", 1.2, 1.4),
                                HeyLifeWords.Word("Bob", 1.4, 1.8),
                                HeyLifeWords.Word("wait", 2.3, 2.5),
                            ),
                        )
                    }
                },
                fetchRequestEnd = { lines -> if (lines.size >= 2) HeyLifeRequestEndReading.Request(1) else null },
                fetchVerified = { HeyLifeVerified(text = "Call Ana", isPartlyUnconfirmed = true) },
                sendVerified = { send, _ -> sent += send; HeyLifeSendOutcome.Accepted },
                nowMs = { 1_000L },
                livePollMs = 20L,
                quietEndMs = 60_000L,
                maxListeningMs = 60_000L,
            )

            coord.onWake(1_000L, 1_300L)
            coord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            delay(200L)

            assertEquals(1, sent.size)
            assertTrue(sent.single().isClosed)
            assertTrue(sent.single().isPartlyUnconfirmed)
            // Closed cut is strict (no SPEECH_PADDING_MS added).
            assertEquals(1_900L, capturedThrough.last())
            assertTrue(coord.state.value?.isClosed == true)

            // Speech arriving after a close must NOT reopen Listening.
            coord.onSpeechFrame(4_000L, isVoice = true, frameMs = 300L)
            assertEquals(SpokenAskState.Phase.Transcribing, coord.state.value?.phase)
        } finally {
            scope.cancel()
        }
    }

    @Test fun server503HeldTranscriptionOffAndIdentityBusyBranchCleanly() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val heldCues = mutableListOf<HeyLifeCueRouter.Output>()
            val heldCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 1_000L, 2_000L) },
                fetchVerified = { throw HeyLifeServerError(503, "held", "Held") },
                emitCue = { heldCues += it },
                nowMs = { 1_500L },
                livePollMs = 60_000L,
                quietEndMs = 20L,
            )
            heldCoord.onWake(1_000L, 1_300L)
            heldCoord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            delay(80L)
            assertNull(heldCoord.state.value)
            assertFalse(heldCues.any { it == HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.FAILURE) })

            val offCues = mutableListOf<HeyLifeCueRouter.Output>()
            val offCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 1_000L, 2_000L) },
                fetchVerified = { throw HeyLifeServerError(503, "transcription_off", "Off") },
                emitCue = { offCues += it },
                nowMs = { 1_500L },
                livePollMs = 60_000L,
                quietEndMs = 20L,
            )
            offCoord.onWake(2_000L, 2_300L)
            offCoord.onSpeechFrame(2_000L, isVoice = true, frameMs = 600L)
            delay(80L)
            assertEquals(SpokenAskState.Phase.Ended(HeyLifeEnd.TranscriptionOff), offCoord.state.value?.phase)
            assertTrue(offCoord.state.value?.showsBanner == true)
            assertTrue(offCues.any { it == HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.FAILURE) })

            var busyCalls = 0
            val busyCues = mutableListOf<HeyLifeCueRouter.Output>()
            val busyCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 1_000L, 2_000L) },
                fetchVerified = {
                    busyCalls++
                    throw HeyLifeServerError(503, "identity_busy", "Busy")
                },
                emitCue = { busyCues += it },
                nowMs = { 1_500L },
                livePollMs = 60_000L,
                quietEndMs = 20L,
            )
            busyCoord.onWake(3_000L, 3_300L)
            busyCoord.onSpeechFrame(3_000L, isVoice = true, frameMs = 600L)
            delay(80L)
            assertEquals(1, busyCalls)
            assertEquals(HeyLifeWait.Recording, busyCoord.state.value?.waitingOn)
            assertEquals(SpokenAskState.Phase.Transcribing, busyCoord.state.value?.phase)
            assertFalse(busyCues.any { it == HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.FAILURE) })
        } finally {
            scope.cancel()
        }
    }

    @Test fun cancelAskNotifiesHostAndSendVerifiedPropagatesAnsweringAnsweredAndEntryEnded() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val cancelled = mutableListOf<Triple<Long, Long, String?>>()
            val cancelCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                cancelTurn = { ws, at, reason -> cancelled += Triple(ws, at, reason); true },
                nowMs = { 1_900L },
                livePollMs = 60_000L,
            )
            cancelCoord.onWake(1_000L, 1_300L)
            assertTrue(cancelCoord.cancelAsk())
            assertNull(cancelCoord.state.value)
            assertEquals(listOf(Triple(1_000L, 1_900L, null)), cancelled)

            val cues = mutableListOf<HeyLifeCueRouter.Output>()
            var sentFollowUp: HeyLifeVerifiedSend? = null
            val answerCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 5_500L, 7_000L, isContinuation = true) },
                fetchVerified = { HeyLifeVerified(text = "And remind me too") },
                sendVerified = { send, onProgress ->
                    sentFollowUp = send
                    onProgress(HeyLifeSendOutcome.Answering(entry = 42, step = "Checking calendar"))
                    HeyLifeSendOutcome.Answered(entry = 42, firstLine = "Done, set for 9.")
                },
                emitCue = { cues += it },
                nowMs = { 5_500L },
                livePollMs = 60_000L,
                quietEndMs = 20L,
            )
            answerCoord.onWake(1_000L, 1_300L)
            answerCoord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            delay(80L)
            // Follow-up speechStartMs is NOT clamped to wakeStartMs.
            assertEquals(5_500L, sentFollowUp?.speechStartMs)
            assertEquals(SpokenAskState.Phase.Answered(42, "Done, set for 9."), answerCoord.state.value?.phase)
            assertFalse(answerCoord.state.value?.showsBanner == true)
            assertTrue(cues.any { it == HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.ANSWERED) })

            // Thread batch fallback resolves a Transcribing ask into EntryEnded.
            val fallbackCues = mutableListOf<HeyLifeCueRouter.Output>()
            val fallbackCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 2_000L, 2_600L) },
                fetchVerified = { HeyLifeVerified(why = "not_his") },
                emitCue = { fallbackCues += it },
                nowMs = { 1_000L },
                livePollMs = 60_000L,
                quietEndMs = 20L,
            )
            fallbackCoord.onWake(2_000L, 2_300L)
            fallbackCoord.onSpeechFrame(2_000L, isVoice = true, frameMs = 600L)
            delay(60L)
            assertEquals(SpokenAskState.Phase.Transcribing, fallbackCoord.state.value?.phase)
            assertEquals(HeyLifeWait.Recording, fallbackCoord.state.value?.waitingOn)
            assertNull(fallbackCoord.state.value?.sent)
            fallbackCoord.onThreadEntries(
                listOf(HeyLifeThreadUpdate(wakeStartMs = 2_100L, entry = 99, answer = null, error = "Couldn’t run.", canContinue = true, step = null)),
                activePairingId = "p1",
            )
            assertEquals(SpokenAskState.Phase.EntryEnded(99, "Couldn’t run.", canContinue = true), fallbackCoord.state.value?.phase)
            assertTrue(fallbackCues.any { it == HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.FAILURE) })
        } finally {
            scope.cancel()
        }
    }

    @Test fun noHeyLifeInHisWordsClosesTheAskAtOnce() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var checks = 0
            val coord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 1_000L, 2_200L) },
                fetchVerified = { checks++; HeyLifeVerified(why = "no_wake") },
                nowMs = { 1_500L },
                livePollMs = 60_000L,
                quietEndMs = 20L,
            )
            coord.onWake(1_000L, 1_300L)
            coord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            delay(60L)
            assertNull(coord.state.value)
        } finally {
            scope.cancel()
        }
    }

    @Test fun aFalseAlarmClosesWhileHeStillTalksAtTheSecondNo() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var checks = 0
            val coord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 1_000L, 2_200L) },
                fetchVerified = { checks++; HeyLifeVerified(why = "no_wake") },
                nowMs = { 1_500L },
                livePollMs = 60_000L,
                quietEndMs = 60_000L,
                speculativeQuietMs = 10L,
            )
            coord.onWake(1_000L, 1_300L)
            coord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            delay(60L)
            assertEquals(1, checks)
            assertEquals(SpokenAskState.Phase.Listening, coord.state.value?.phase)
            coord.onSpeechFrame(1_600L, isVoice = true, frameMs = 600L)
            delay(60L)
            assertEquals(2, checks)
            assertNull(coord.state.value)
        } finally {
            scope.cancel()
        }
    }

    @Test fun speechResumingCancelsInFlightVerificationAndQuietOrLossBlocksAutoSend() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val gate = CompletableDeferred<HeyLifeVerified>()
            var sentCount = 0
            val coord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 1_000L, 2_200L) },
                fetchVerified = { gate.await() },
                sendVerified = { _, _ -> sentCount++; HeyLifeSendOutcome.Accepted },
                nowMs = { 1_500L },
                livePollMs = 60_000L,
                quietEndMs = 60_000L,
            )

            coord.onWake(1_000L, 1_300L)
            coord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            coord.onSpeechFrame(2_800L, isVoice = false, frameMs = 100L)
            assertEquals(SpokenAskState.Phase.Transcribing, coord.state.value?.phase)

            coord.onSpeechFrame(3_000L, isVoice = true, frameMs = 200L)
            assertEquals(SpokenAskState.Phase.Listening, coord.state.value?.phase)
            gate.complete(HeyLifeVerified(text = "Half sentence"))
            delay(30L)
            assertEquals(0, sentCount)

            val spans = listOf(QuietInterval("p1", 1_000L, 2_000L))
            assertTrue(isHeyLifeRangeQuiet(1_500L, 1_600L, isPlaybackHeard = false, isDictating = false, outboxIntervals = spans, pairingId = "p1"))
            assertFalse(isHeyLifeRangeQuiet(1_500L, 1_600L, isPlaybackHeard = false, isDictating = false, outboxIntervals = spans, pairingId = "p2"))
            assertTrue(isHeyLifeRangeQuiet(5_000L, 5_100L, isPlaybackHeard = true, isDictating = false, outboxIntervals = emptyList(), pairingId = "p1"))
            assertTrue(isHeyLifeRangeQuiet(5_000L, 5_100L, isPlaybackHeard = false, isDictating = true, outboxIntervals = emptyList(), pairingId = "p1"))
            assertFalse(isHeyLifeRangeQuiet(2_100L, 2_500L, isPlaybackHeard = false, isDictating = false, outboxIntervals = spans, pairingId = "p1"))

            // Packet loss and pendant restart checks.
            val clean = listOf(
                LiveOpusPacket(1_000L, boot = 1, pageIndex = 1, uptimeMs = 100L, byteArrayOf(1)),
                LiveOpusPacket(1_040L, boot = 1, pageIndex = 1, uptimeMs = 120L, byteArrayOf(2)), // 20 ms jitter allowed
            )
            assertFalse(hasExcessiveLossOrRestart(clean))

            val restarted = listOf(
                LiveOpusPacket(1_000L, boot = 1, pageIndex = 1, uptimeMs = 100L, byteArrayOf(1)),
                LiveOpusPacket(1_020L, boot = 2, pageIndex = 2, uptimeMs = 20L, byteArrayOf(2)),
            )
            assertTrue(hasExcessiveLossOrRestart(restarted))

            val bigGap = listOf(
                LiveOpusPacket(1_000L, boot = 1, pageIndex = 1, uptimeMs = 100L, byteArrayOf(1)),
                LiveOpusPacket(1_400L, boot = 1, pageIndex = 2, uptimeMs = 500L, byteArrayOf(2)),
            )
            assertTrue(hasExcessiveLossOrRestart(bigGap))

            // Healthy multi-packet chunk crossing a page boundary with per-packet incremented uptime must pass.
            val crossPage = (0 until 20).map { idx ->
                LiveOpusPacket(
                    startMs = 1_000L + idx * 20L,
                    boot = 1,
                    pageIndex = if (idx < 12) 1L else 2L,
                    uptimeMs = 100L + idx * 20L,
                    data = byteArrayOf(idx.toByte()),
                )
            }
            assertFalse(hasExcessiveLossOrRestart(crossPage))

            var quietVerifyCalls = 0
            val quietCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                isQuiet = { start, end -> isHeyLifeRangeQuiet(start, end, false, false, spans, "p1") },
                audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 1_200L, 1_800L) },
                fetchVerified = { quietVerifyCalls++; HeyLifeVerified(text = "Leak") },
                sendVerified = { _, _ -> sentCount++; HeyLifeSendOutcome.Accepted },
                nowMs = { 1_200L },
                livePollMs = 60_000L,
                quietEndMs = 20L,
            )
            quietCoord.onWake(1_200L, 1_400L)
            quietCoord.onSpeechFrame(1_200L, isVoice = true, frameMs = 600L)
            delay(80L)
            assertEquals(0, quietVerifyCalls)
            assertEquals(0, sentCount)
        } finally {
            scope.cancel()
        }
    }

    @Test fun earlierStopDoesNotCancelTheNextWakesVerification() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var online = false
            val verified = CompletableDeferred<Unit>()
            val coord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 20_000L, 21_000L) },
                fetchVerified = { verified.complete(Unit); HeyLifeVerified(text = "New question") },
                cancelTurn = { _, _, _ -> online },
                nowMs = { 20_000L },
                livePollMs = 60_000L,
                quietEndMs = 100L,
            )
            val first = coord.onWake(1_000L, 1_300L)!!
            coord.sync { onAnswering(first.id, entry = 7, step = "Thinking", pairingId = "p1") }
            assertTrue(coord.stopAsk(first.id))
            val second = coord.onWake(20_000L, 20_300L)!!
            coord.onSpeechFrame(20_000L, isVoice = true, frameMs = 600L)
            online = true
            assertTrue(coord.flushPendingCancelsNow())
            assertEquals(second.id, coord.state.value?.id)
            kotlinx.coroutines.withTimeout(2_000L) { verified.await() }
        } finally {
            scope.cancel()
        }
    }

    @Test fun verifyTimeoutLeavesAskInTranscribingWithoutRetryAndItsStopIsKeptUntilLifeTakesIt() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var attempts = 0
            var isLifeUp = false
            val cancels = mutableListOf<Pair<Long, Long>>()
            var stored = emptyList<PendingWakeCancel>()
            val coord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 1_000L, 2_000L) },
                fetchVerified = {
                    attempts++
                    delay(500L)
                    HeyLifeVerified(text = "Late")
                },
                cancelTurn = { ws, at, _ -> cancels += ws to at; isLifeUp },
                savePendingCancels = { stored = it },
                nowMs = { 1_000L },
                livePollMs = 60_000L,
                quietEndMs = 20L,
                verifyTimeoutMs = 40L,
            )
            val ask = coord.onWake(1_000L, 1_300L)!!
            coord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            delay(150L)
            assertEquals(1, attempts)
            assertEquals(SpokenAskState.Phase.Transcribing, coord.state.value?.phase)

            coord.sync { onAnswering(ask.id, entry = 7, step = "Thinking", pairingId = "p1") }
            assertTrue(coord.stopAsk(ask.id))
            // Life did not take it: kept on disk, and still "Stopping…".
            assertTrue(coord.isStopping.value)
            assertEquals(listOf(1_000L), stored.map { it.wakeStartMs })
            isLifeUp = true
            assertTrue(coord.flushPendingCancelsNow())
            assertTrue(stored.isEmpty())
            assertEquals(listOf(1_000L to 1_000L, 1_000L to 1_000L), cancels)
            // Its entry says how it ended.
            assertTrue(coord.isStopping.value)
            coord.onPairingChanged("p2")
            assertNull(coord.state.value)
            assertFalse(coord.isStopping.value)
        } finally {
            scope.cancel()
        }
    }

    @Test fun twoPreviewSpokenCancelEndsCalmlyAndNoRequestNeverCutsMidSpeech() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var poll = 0
            val cancelled = mutableListOf<Triple<Long, Long, String?>>()
            val cues = mutableListOf<HeyLifeCueRouter.Output>()
            var sentCount = 0
            val coord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ ->
                    when (poll) {
                        0 -> HeyLifeAudioWindow(byteArrayOf(1), 1_000L, 2_000L)
                        1 -> HeyLifeAudioWindow(byteArrayOf(1, 2), 1_000L, 3_000L)
                        else -> HeyLifeAudioWindow(byteArrayOf(1, 2, 3), 1_000L, 4_000L)
                    }
                },
                fetchWords = {
                    poll++
                    when (poll) {
                        1 -> HeyLifeWords(
                            text = "Check demos",
                            words = listOf(HeyLifeWords.Word("Check", 0.5, 0.7), HeyLifeWords.Word("demos", 0.7, 0.9)),
                        )
                        2 -> HeyLifeWords(
                            text = "Check demos skip that",
                            words = listOf(
                                HeyLifeWords.Word("Check", 0.5, 0.7),
                                HeyLifeWords.Word("demos", 0.7, 0.9),
                                HeyLifeWords.Word("skip", 1.2, 1.5),
                                HeyLifeWords.Word("that", 1.5, 1.8),
                            ),
                        )
                        else -> HeyLifeWords(
                            text = "Check demos skip that please",
                            words = listOf(
                                HeyLifeWords.Word("Check", 0.5, 0.7),
                                HeyLifeWords.Word("demos", 0.7, 0.9),
                                HeyLifeWords.Word("skip", 1.2, 1.5),
                                HeyLifeWords.Word("that", 1.5, 1.8),
                                HeyLifeWords.Word("please", 2.2, 2.5),
                            ),
                        )
                    }
                },
                fetchRequestEnd = { HeyLifeRequestEndReading.Cancelled },
                fetchVerified = { sentCount++; HeyLifeVerified(text = "Should not run") },
                cancelTurn = { ws, at, reason -> cancelled += Triple(ws, at, reason); true },
                emitCue = { cues += it },
                nowMs = { 2_500L },
                livePollMs = 20L,
                quietEndMs = 60_000L,
                maxListeningMs = 60_000L,
            )

            coord.onWake(1_000L, 1_300L)
            coord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            delay(160L)

            assertEquals(0, sentCount)
            assertEquals(SpokenAskState.Phase.Ended(HeyLifeEnd.SpokenCancelled), coord.state.value?.phase)
            assertTrue(coord.state.value?.showsBanner == true)
            assertFalse(cues.any { it == HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.FAILURE) })
            assertEquals(listOf(Triple(1_000L, 2_500L, "spoken_cancelled")), cancelled)

            // Mid-speech NoRequest must not cut or cancel Listening.
            var noReqPolls = 0
            val noReqCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1), 5_000L, 6_000L) },
                fetchWords = {
                    noReqPolls++
                    HeyLifeWords(text = "Hey Life...", words = listOf(HeyLifeWords.Word("Hey", 0.1, 0.3)))
                },
                fetchRequestEnd = { HeyLifeRequestEndReading.NoRequest },
                nowMs = { 5_500L },
                livePollMs = 20L,
                quietEndMs = 60_000L,
                maxListeningMs = 60_000L,
            )
            noReqCoord.onWake(5_000L, 5_300L)
            delay(100L)
            assertTrue(noReqPolls >= 2)
            assertEquals(SpokenAskState.Phase.Listening, noReqCoord.state.value?.phase)
        } finally {
            scope.cancel()
        }
    }

    @Test fun manualCancelCoversAllJoinedWakesAndRetriesAcrossReconnect() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var stored = emptyList<PendingWakeCancel>()
            var online = false
            val delivered = mutableListOf<Triple<Long, Long, String?>>()

            val first = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                cancelTurn = { ws, at, reason ->
                    if (!online) return@HeyLifeLiveCoordinator false
                    delivered += Triple(ws, at, reason)
                    true
                },
                loadPendingCancels = { stored },
                savePendingCancels = { stored = it },
                nowMs = { 8_000L },
                livePollMs = 60_000L,
            )
            // First wake + second joined wake within the join window.
            first.onWake(1_000L, 1_300L)
            first.onWake(4_000L, 4_300L)
            assertTrue(first.cancelAsk())
            assertEquals(0, delivered.size)
            assertEquals(listOf(1_000L, 4_000L), stored.map { it.wakeStartMs })
            assertFalse(first.flushPendingCancelsNow())

            // Simulate app restart / reconnect with a new coordinator reading the persisted queue.
            online = true
            val restarted = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                cancelTurn = { ws, at, reason ->
                    delivered += Triple(ws, at, reason)
                    true
                },
                loadPendingCancels = { stored },
                savePendingCancels = { stored = it },
                nowMs = { 9_000L },
                livePollMs = 60_000L,
            )
            assertTrue(restarted.flushPendingCancelsNow())
            assertEquals(listOf(1_000L, 4_000L), delivered.map { it.first })
            assertTrue(stored.isEmpty())

            // Empty thread refresh (`onThreadEntries(emptyList(), ...)`) also flushes persisted offline cancels.
            stored = listOf(PendingWakeCancel("p1", 7_000L, 7_500L, null))
            val onEmptyRefresh = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                cancelTurn = { ws, at, reason ->
                    delivered += Triple(ws, at, reason)
                    true
                },
                loadPendingCancels = { stored },
                savePendingCancels = { stored = it },
                nowMs = { 10_000L },
                livePollMs = 60_000L,
            )
            onEmptyRefresh.onThreadEntries(emptyList(), "p1")
            delay(50L)
            assertEquals(listOf(1_000L, 4_000L, 7_000L), delivered.map { it.first })
            assertTrue(stored.isEmpty())

            // Joining a second wake while Transcribing cancels in-flight verification, restarts live words,
            // and a spoken cancel stamps "spoken_cancelled" only on the primary wake (joined wake stays invisible).
            val verifyGate = CompletableDeferred<HeyLifeVerified>()
            var livePollsAfterJoin = 0
            var verifyCancelled = false
            val spokenCancels = mutableListOf<Triple<Long, Long, String?>>()
            val joinCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ ->
                    when (livePollsAfterJoin) {
                        0 -> HeyLifeAudioWindow(byteArrayOf(1), 1_000L, 2_000L)
                        1 -> HeyLifeAudioWindow(byteArrayOf(1, 2), 1_000L, 3_000L)
                        else -> HeyLifeAudioWindow(byteArrayOf(1, 2, 3), 1_000L, 4_000L)
                    }
                },
                fetchWords = {
                    livePollsAfterJoin++
                    when (livePollsAfterJoin) {
                        1 -> HeyLifeWords(
                            text = "Check demos",
                            words = listOf(HeyLifeWords.Word("Check", 0.5, 0.7), HeyLifeWords.Word("demos", 0.7, 0.9)),
                        )
                        2 -> HeyLifeWords(
                            text = "Check demos skip that",
                            words = listOf(
                                HeyLifeWords.Word("Check", 0.5, 0.7),
                                HeyLifeWords.Word("demos", 0.7, 0.9),
                                HeyLifeWords.Word("skip", 1.2, 1.5),
                                HeyLifeWords.Word("that", 1.5, 1.8),
                            ),
                        )
                        else -> HeyLifeWords(
                            text = "Check demos skip that please",
                            words = listOf(
                                HeyLifeWords.Word("Check", 0.5, 0.7),
                                HeyLifeWords.Word("demos", 0.7, 0.9),
                                HeyLifeWords.Word("skip", 1.2, 1.5),
                                HeyLifeWords.Word("that", 1.5, 1.8),
                                HeyLifeWords.Word("please", 2.2, 2.5),
                            ),
                        )
                    }
                },
                fetchRequestEnd = { HeyLifeRequestEndReading.Cancelled },
                fetchVerified = {
                    try {
                        verifyGate.await()
                    } finally {
                        verifyCancelled = true
                    }
                },
                cancelTurn = { ws, at, reason -> spokenCancels += Triple(ws, at, reason); true },
                nowMs = { 3_500L },
                livePollMs = 20L,
                quietEndMs = 60_000L,
                maxListeningMs = 60_000L,
            )
            joinCoord.onWake(1_000L, 1_300L)
            joinCoord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            joinCoord.onSpeechFrame(2_900L, isVoice = false, frameMs = 100L)
            assertEquals(SpokenAskState.Phase.Transcribing, joinCoord.state.value?.phase)
            livePollsAfterJoin = 0
            joinCoord.onWake(4_000L, 4_300L)
            assertEquals(SpokenAskState.Phase.Listening, joinCoord.state.value?.phase)
            delay(140L)
            assertTrue("in-flight verifyJob must be cancelled on joined wake", verifyCancelled)
            assertTrue("live word polling must resume after joined wake", livePollsAfterJoin >= 2)
            assertEquals(
                listOf(Triple(1_000L, 3_500L, "spoken_cancelled"), Triple(4_000L, 3_500L, null)),
                spokenCancels,
            )
        } finally {
            scope.cancel()
        }
    }

    @Test fun speculativeVerifyAdoptsOnSilenceClockCancelsOnResumeAndFallsBackOnNewAudioBeforePadding() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            // 1. Silence clock starts speculative verify early and adopts at full quiet with only 1 server call.
            var calls = 0
            val sent = mutableListOf<HeyLifeVerifiedSend>()
            val coord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, through -> HeyLifeAudioWindow(byteArrayOf(1, 2), 1_000L, through ?: 2_600L) },
                fetchVerified = {
                    calls++
                    HeyLifeVerified(text = "Check the weather")
                },
                sendVerified = { s, _ -> sent += s; HeyLifeSendOutcome.Accepted },
                nowMs = { 1_600L },
                livePollMs = 60_000L,
                quietEndMs = 120L,
                speculativeQuietMs = 50L,
            )
            coord.onWake(1_000L, 1_300L)
            coord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            delay(80L)
            assertEquals("speculative verify must start before quietEndMs", 1, calls)
            assertEquals("must not send before full quietEndMs", 0, sent.size)
            assertEquals(SpokenAskState.Phase.Listening, coord.state.value?.phase)
            delay(80L)
            assertEquals("must adopt speculative result without a second server call", 1, calls)
            assertEquals(listOf("Check the weather"), sent.map { it.text })
            assertEquals("auto-send must keep byTap=false", listOf(false), sent.map { it.byTap })

            // 2. Resumed speech cancels speculative verify with zero premature sends.
            var resumeCalls = 0
            val resumeSent = mutableListOf<HeyLifeVerifiedSend>()
            val resumeGate = CompletableDeferred<HeyLifeVerified>()
            var resumeCancelled = false
            val resumeCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1, 2), 1_000L, 2_000L) },
                fetchVerified = {
                    resumeCalls++
                    if (resumeCalls == 1) {
                        try {
                            resumeGate.await()
                        } finally {
                            resumeCancelled = true
                        }
                    } else {
                        HeyLifeVerified(text = "Full extended request")
                    }
                },
                sendVerified = { s, _ -> resumeSent += s; HeyLifeSendOutcome.Accepted },
                nowMs = { 1_600L },
                livePollMs = 60_000L,
                quietEndMs = 120L,
                speculativeQuietMs = 50L,
            )
            resumeCoord.onWake(1_000L, 1_300L)
            resumeCoord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            delay(75L)
            assertEquals(1, resumeCalls)
            resumeCoord.onSpeechFrame(1_700L, isVoice = true, frameMs = 300L)
            delay(20L)
            assertTrue("resumed speech must cancel speculative verify", resumeCancelled)
            assertTrue("resumed speech must never send prematurely", resumeSent.isEmpty())

            // 3. New non-voice frame arriving past snapToMs before full 1 s padding rejects adoption and re-verifies.
            var fallCalls = 0
            val fallSent = mutableListOf<HeyLifeVerifiedSend>()
            val fallCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, through ->
                    val end = if (fallCalls == 0) 2_100L else (through ?: 2_900L)
                    HeyLifeAudioWindow(byteArrayOf(1, 2), 1_000L, end)
                },
                fetchVerified = {
                    fallCalls++
                    HeyLifeVerified(text = if (fallCalls == 1) "partial" else "complete")
                },
                sendVerified = { s, _ -> fallSent += s; HeyLifeSendOutcome.Accepted },
                nowMs = { 1_600L },
                livePollMs = 60_000L,
                quietEndMs = 160L,
                speculativeQuietMs = 50L,
            )
            fallCoord.onWake(1_000L, 1_300L)
            fallCoord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            delay(75L)
            assertEquals(1, fallCalls)
            // Frame arrives between snapToMs (2100) and lastVoice + 1000 (2600), then quiet ends at 2900.
            fallCoord.onSpeechFrame(2_200L, isVoice = false, frameMs = 200L)
            fallCoord.onSpeechFrame(2_800L, isVoice = false, frameMs = 100L)
            delay(40L)
            assertEquals("must fall back to full verify when new audio arrived before padding", 2, fallCalls)
            assertEquals(listOf("complete"), fallSent.map { it.text })

            // 4. Quiet range starting between speculative start and full quiet blocks adoption.
            var quietNow = false
            var quietCalls = 0
            val quietSent = mutableListOf<HeyLifeVerifiedSend>()
            val quietCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, through -> HeyLifeAudioWindow(byteArrayOf(1, 2), 1_000L, through ?: 2_600L) },
                isQuiet = { _, _ -> quietNow },
                fetchVerified = {
                    quietCalls++
                    HeyLifeVerified(text = "Should not send")
                },
                sendVerified = { s, _ -> quietSent += s; HeyLifeSendOutcome.Accepted },
                nowMs = { 1_600L },
                livePollMs = 60_000L,
                quietEndMs = 120L,
                speculativeQuietMs = 50L,
            )
            quietCoord.onWake(1_000L, 1_300L)
            quietCoord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            delay(75L)
            assertEquals(1, quietCalls)
            quietNow = true
            delay(80L)
            assertTrue("quiet range before full quiet must block adoption and sending", quietSent.isEmpty())

            // 5. Continuous non-voice frames trigger speculative verify at 1.0 s (SPEECH_PADDING_MS) and adopt at 1.2 s.
            var contCalls = 0
            val contSent = mutableListOf<HeyLifeVerifiedSend>()
            val contCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, through -> HeyLifeAudioWindow(byteArrayOf(1, 2), 1_000L, through ?: 2_600L) },
                fetchVerified = {
                    contCalls++
                    HeyLifeVerified(text = "Continuous verified")
                },
                sendVerified = { s, _ -> contSent += s; HeyLifeSendOutcome.Accepted },
                nowMs = { 1_600L },
                livePollMs = 60_000L,
                quietEndMs = 60_000L,
                speculativeQuietMs = 60_000L,
            )
            contCoord.onWake(1_000L, 1_300L)
            contCoord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            // At 0.6 s silence (< 1.0 s SPEECH_PADDING_MS), continuous path does NOT speculate yet.
            contCoord.onSpeechFrame(2_100L, isVoice = false, frameMs = 100L)
            delay(20L)
            assertEquals(0, contCalls)
            // At 1.0 s silence (frameEnd 2600 - lastVoice 1600 == 1000), continuous path launches speculative verify.
            contCoord.onSpeechFrame(2_500L, isVoice = false, frameMs = 100L)
            delay(20L)
            assertEquals(1, contCalls)
            assertEquals(SpokenAskState.Phase.Listening, contCoord.state.value?.phase)
            // At 1.2 s silence, cutAndVerify adopts the completed speculative result with zero extra calls.
            contCoord.onSpeechFrame(2_700L, isVoice = false, frameMs = 100L)
            delay(20L)
            assertEquals(1, contCalls)
            assertEquals(listOf("Continuous verified"), contSent.map { it.text })

            // 6. Resuming speech AFTER speculative adoption propagates cancellation to the in-flight server call.
            val adoptedGate = CompletableDeferred<HeyLifeVerified>()
            var adoptedCancelled = false
            val adoptedSent = mutableListOf<HeyLifeVerifiedSend>()
            val adoptedCoord = HeyLifeLiveCoordinator(
                scope = scope,
                pairingId = { "p1" },
                audioWindow = { _, through -> HeyLifeAudioWindow(byteArrayOf(1, 2), 1_000L, through ?: 2_600L) },
                fetchVerified = {
                    try {
                        adoptedGate.await()
                    } finally {
                        adoptedCancelled = true
                    }
                },
                sendVerified = { s, _ -> adoptedSent += s; HeyLifeSendOutcome.Accepted },
                nowMs = { 1_600L },
                livePollMs = 60_000L,
                quietEndMs = 120L,
                speculativeQuietMs = 50L,
            )
            adoptedCoord.onWake(1_000L, 1_300L)
            adoptedCoord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
            delay(150L)
            assertEquals(SpokenAskState.Phase.Transcribing, adoptedCoord.state.value?.phase)
            adoptedCoord.onSpeechFrame(2_000L, isVoice = true, frameMs = 200L)
            delay(20L)
            assertTrue("cancelling verifyJob after adoption must cancel in-flight speculative job", adoptedCancelled)
            assertTrue(adoptedSent.isEmpty())
        } finally {
            scope.cancel()
        }
    }

    @Test fun cutAndVerifyWarmsRequestEndOnlyWhenAllowedAndNotDictatingOrQuiet() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            suspend fun runCase(dictating: Boolean, quiet: Boolean): Int {
                var warmed = 0
                var dictatingNow = false
                var quietNow = false
                val coord = HeyLifeLiveCoordinator(
                    scope = scope,
                    pairingId = { "p1" },
                    audioWindow = { _, _ -> HeyLifeAudioWindow(byteArrayOf(1, 2), 1_000L, 2_200L) },
                    isDictating = { dictatingNow },
                    isQuiet = { _, _ -> quietNow },
                    fetchWords = { HeyLifeWords(text = "Hey Life check my schedule") },
                    fetchRequestEnd = {
                        warmed++
                        HeyLifeRequestEndReading.Request(last = 1)
                    },
                    fetchVerified = { HeyLifeVerified(text = "Hey Life check my schedule") },
                    sendVerified = { _, _ -> HeyLifeSendOutcome.Accepted },
                    nowMs = { 2_200L },
                    livePollMs = 15L,
                    quietEndMs = 60_000L,
                    speculativeQuietMs = 60_000L,
                )
                coord.onWake(1_000L, 1_300L)
                coord.onSpeechFrame(1_000L, isVoice = true, frameMs = 600L)
                delay(40L)
                assertEquals("preview words must be populated before cutAndVerify", "Hey Life check my schedule", coord.state.value?.words)
                dictatingNow = dictating
                quietNow = quiet
                // Quiet cut at 1.2 s past lastVoice (1_600 -> 2_800), with previewToMs (2_200) >= throughMs (1_600).
                coord.onSpeechFrame(2_800L, isVoice = false, frameMs = 100L)
                delay(30L)
                return warmed
            }

            assertEquals("must warm requestEnd when preview covers speechEnd and allowed", 1, runCase(dictating = false, quiet = false))
            assertEquals("must never warm requestEnd during active dictation", 0, runCase(dictating = true, quiet = false))
            assertEquals("must never warm requestEnd during a quiet range", 0, runCase(dictating = false, quiet = true))
        } finally {
            scope.cancel()
        }
    }
}
