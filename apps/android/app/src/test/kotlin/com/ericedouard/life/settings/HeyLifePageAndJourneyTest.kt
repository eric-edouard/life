package com.ericedouard.life.settings

import com.ericedouard.life.pendant.CatchUp
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.settings.phone.HeyLifeReadiness
import com.ericedouard.life.settings.phone.HeyLifeSetup
import com.ericedouard.life.settings.phone.LatestTurns
import com.ericedouard.life.settings.phone.SoundJourney
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests for Order V6: Hey Life readiness, Sound Journey invariants, and Just heard decoding. */
class HeyLifePageAndJourneyTest {
    private val readyReadiness = HeyLifeReadiness(
        observedAt = "2026-12-25T00:00:00Z",
        missedWakeTurns = emptyList(),
        wakes = HeyLifeReadiness.Wakes(verified = 2, refusedForVoice = 0, windowDays = 7),
        provider = HeyLifeReadiness.Provider(),
        voiceServerReachable = true,
    )

    private fun baseSetup(
        needsWords: Boolean = false,
        voice: HeyLifeSetup.Voice? = HeyLifeSetup.Voice.Known,
        hasPendant: Boolean = true,
        isOn: Boolean? = true,
        readiness: HeyLifeReadiness? = readyReadiness,
        isComputerAway: Boolean = false,
        isPendantAway: Boolean = false,
        isAiSignedOut: Boolean = false,
        hasHeard: Boolean = false,
    ) = HeyLifeSetup(
        needsWords = needsWords,
        voice = voice,
        hasPendant = hasPendant,
        isOn = isOn,
        readiness = readiness,
        isComputerAway = isComputerAway,
        isPendantAway = isPendantAway,
        isAiSignedOut = isAiSignedOut,
        hasHeard = hasHeard,
    )

    @Test fun heyLifeSetupRespectsStepPriority() {
        assertEquals(HeyLifeSetup.Step.Words, baseSetup(needsWords = true, isComputerAway = true).next)
        assertEquals(HeyLifeSetup.Step.ComputerAway, baseSetup(isComputerAway = true, voice = null).next)
        assertEquals(
            HeyLifeSetup.Step.ComputerAway,
            baseSetup(readiness = readyReadiness.copy(voiceServerReachable = false)).next,
        )
        assertEquals(HeyLifeSetup.Step.Unread, baseSetup(voice = null).next)
        assertEquals(HeyLifeSetup.Step.Voice, baseSetup(voice = HeyLifeSetup.Voice.Unknown, hasPendant = false).next)
        assertEquals(HeyLifeSetup.Step.NeedsPendant, baseSetup(hasPendant = false, isOn = false).next)
        assertEquals(HeyLifeSetup.Step.Off, baseSetup(isOn = false, isPendantAway = true).next)
        assertEquals(HeyLifeSetup.Step.PendantAway, baseSetup(isPendantAway = true, isAiSignedOut = true).next)
        assertEquals(
            HeyLifeSetup.Step.MoreVoice,
            baseSetup(readiness = readyReadiness.copy(wakes = HeyLifeReadiness.Wakes(verified = 2, refusedForVoice = 2))).next,
        )
        assertEquals(HeyLifeSetup.Step.AiSignedOut, baseSetup(isAiSignedOut = true).next)
        assertEquals(HeyLifeSetup.Step.Unread, baseSetup(isOn = null).next)
        assertEquals(HeyLifeSetup.Step.Unread, baseSetup(readiness = null).next)
        assertEquals(
            HeyLifeSetup.Step.TryIt,
            baseSetup(readiness = readyReadiness.copy(wakes = HeyLifeReadiness.Wakes(verified = 0, refusedForVoice = 0))).next,
        )
        assertEquals(
            HeyLifeSetup.Step.Ready,
            baseSetup(
                readiness = readyReadiness.copy(wakes = HeyLifeReadiness.Wakes(verified = 0, refusedForVoice = 0)),
                hasHeard = true,
            ).next,
        )
        assertEquals(HeyLifeSetup.Step.Ready, baseSetup().next)
    }

    @Test fun heyLifeUnreadSaysCheckingOnlyWhileReading() {
        val unread = baseSetup(readiness = null)
        assertEquals("Checking…", unread.line(isReading = true))
        assertEquals(HeyLifeSetup.Step.Unread.line, unread.line(isReading = false))
    }

    @Test fun aiSignedOutDetectsSignInAndKeyRequirements() {
        val signedOutFlag = Integration(id = "ai", name = "AI", group = "ai", needsSignIn = true)
        assertTrue(HeyLifeSetup.isAiSignedOut(signedOutFlag))

        val missingKey = Integration(
            id = "ai",
            name = "AI",
            group = "ai",
            state = Integration.State.WaitingOnUser,
            requirements = listOf(Integration.Requirement(kind = "key", done = false)),
        )
        assertTrue(HeyLifeSetup.isAiSignedOut(missingKey))

        val working = Integration(
            id = "ai",
            name = "AI",
            group = "ai",
            state = Integration.State.Working,
            requirements = listOf(Integration.Requirement(kind = "sign_in", done = false)),
        )
        assertFalse(HeyLifeSetup.isAiSignedOut(working))
        assertFalse(HeyLifeSetup.isAiSignedOut(null))
    }

    @Test fun heyLifeReadinessRejectsEmptyObjectAndHandlesNullBlocker() {
        val rejected = runCatching { HeyLifeReadiness.decode("{}") }.exceptionOrNull()
        assertTrue("Empty readiness JSON must fail strict decode", rejected is IllegalArgumentException)

        val decoded = LatestTurns.decode("""{"passages":[],"wordless":{"blockedBy":null}}""")
        assertNull(decoded.wordless.blockedBy)

        val passingPhoneDust = SoundJourney.compute(
            status = PendantStatus(link = PendantLink.Held, queued = 3L, recordMillis = 1_000L),
            hasPendant = true,
            wordless = LatestTurns.Wordless(),
            isPaired = true,
            isComputerAway = false,
            nowMillis = 10_000L,
        )
        assertEquals(SoundJourney.Holding.Nothing, passingPhoneDust.holding(SoundJourney.Place.Phone))
        assertEquals(SoundJourney.Standing.CaughtUp, passingPhoneDust.standing)

        val unknownPhoneDuration = SoundJourney.compute(
            status = PendantStatus(link = PendantLink.Held, queued = 3L, recordMillis = 0L),
            hasPendant = true,
            wordless = LatestTurns.Wordless(),
            isPaired = true,
            isComputerAway = false,
            nowMillis = 10_000L,
        )
        assertEquals(SoundJourney.Holding.Some(null), unknownPhoneDuration.holding(SoundJourney.Place.Phone))
        assertEquals(SoundJourney.Standing.LeavingPhone, unknownPhoneDuration.standing)
    }

    @Test fun pausedPendantIsAChoiceNeverAWarning() {
        val journey = SoundJourney.compute(
            status = PendantStatus(
                link = PendantLink.Held,
                recording = RecordingState.Paused,
                recordMillis = 1_000L,
            ),
            hasPendant = true,
            wordless = LatestTurns.Wordless(),
            isPaired = true,
            isComputerAway = false,
            nowMillis = 1_000_000L,
        )
        assertEquals(SoundJourney.Standing.Paused, journey.standing)
        assertFalse(journey.standing.needsOwner)
        assertFalse(SoundJourney.Standing.Paused.needsOwner)
    }

    @Test fun soundJourneyMapsStagesAndOwnerWarnings() {
        val notPaired = SoundJourney.compute(
            status = PendantStatus(),
            hasPendant = false,
            wordless = null,
            isPaired = false,
            isComputerAway = false,
            nowMillis = 10_000L,
        )
        assertEquals(SoundJourney.Standing.NotPaired, notPaired.standing)
        assertTrue(notPaired.standing.needsOwner)

        val computerAway = SoundJourney.compute(
            status = PendantStatus(link = PendantLink.Held),
            hasPendant = true,
            wordless = LatestTurns.Wordless(),
            isPaired = true,
            isComputerAway = true,
            nowMillis = 10_000L,
        )
        assertEquals(SoundJourney.Standing.ComputerAway, computerAway.standing)
        assertTrue(computerAway.standing.needsOwner)
        assertEquals(SoundJourney.Holding.Unknown, computerAway.holding(SoundJourney.Place.Computer))

        val transcriptionOff = SoundJourney.compute(
            status = PendantStatus(link = PendantLink.Held),
            hasPendant = true,
            wordless = LatestTurns.Wordless(blockedBy = LatestTurns.Wordless.Blocker.TranscriptionOff),
            isPaired = true,
            isComputerAway = false,
            nowMillis = 10_000L,
        )
        assertEquals(SoundJourney.Standing.TranscriptionOff, transcriptionOff.standing)
        assertTrue(transcriptionOff.standing.needsOwner)

        val late = SoundJourney.compute(
            status = PendantStatus(link = PendantLink.Held),
            hasPendant = true,
            wordless = LatestTurns.Wordless(waitingSince = "2026-12-25T00:00:00Z"),
            isPaired = true,
            isComputerAway = false,
            nowMillis = java.time.Instant.parse("2026-12-25T00:10:01Z").toEpochMilli(),
            formatTime = { "00:00" },
        )
        assertEquals(SoundJourney.Standing.WordsLate("00:00"), late.standing)

        val syncingPendant = SoundJourney.compute(
            status = PendantStatus(
                syncing = true,
                link = PendantLink.Copying,
                catchUp = CatchUp.of(left = 12L, now = 0L),
                recordMillis = 1_000L,
            ),
            hasPendant = true,
            wordless = LatestTurns.Wordless(),
            isPaired = true,
            isComputerAway = false,
            nowMillis = 10_000L,
        )
        assertEquals(SoundJourney.Standing.LeavingPendant, syncingPendant.standing)
        assertTrue(syncingPendant.isMoving(SoundJourney.Place.Pendant))

        val uploading = SoundJourney.compute(
            status = PendantStatus(link = PendantLink.Held, queued = 8L, recordMillis = 1_000L),
            hasPendant = true,
            wordless = LatestTurns.Wordless(),
            isPaired = true,
            isComputerAway = false,
            nowMillis = 10_000L,
        )
        assertEquals(SoundJourney.Standing.LeavingPhone, uploading.standing)
        assertTrue(uploading.isMoving(SoundJourney.Place.Phone))

        val transcribing = SoundJourney.compute(
            status = PendantStatus(link = PendantLink.Held, recordMillis = 1_000L),
            hasPendant = true,
            wordless = LatestTurns.Wordless(writingSeconds = 12.0),
            isPaired = true,
            isComputerAway = false,
            nowMillis = 10_000L,
        )
        assertEquals(SoundJourney.Standing.GettingWords, transcribing.standing)
        assertTrue(transcribing.isMoving(SoundJourney.Place.Computer))

        val unknownComputerNeverCaughtUp = SoundJourney.compute(
            status = PendantStatus(link = PendantLink.Held, recordMillis = 1_000L),
            hasPendant = true,
            wordless = null,
            isPaired = true,
            isComputerAway = false,
            nowMillis = 10_000L,
        )
        assertEquals(SoundJourney.Standing.Checking, unknownComputerNeverCaughtUp.standing)

        val passingDustIsCaughtUp = SoundJourney.compute(
            status = PendantStatus(link = PendantLink.Held, catchUp = CatchUp.of(left = 4L, now = 0L), recordMillis = 1_000L),
            hasPendant = true,
            wordless = LatestTurns.Wordless(gatheringSeconds = 3.0),
            isPaired = true,
            isComputerAway = false,
            nowMillis = 10_000L,
        )
        assertEquals(SoundJourney.Standing.CaughtUp, passingDustIsCaughtUp.standing)
    }

    @Test fun latestTurnsDecodesUnknownsSafely() {
        val raw = """
            {
              "passages": [
                {
                  "jobId": "11111111-1111-1111-1111-111111111111",
                  "startAt": "2026-12-25T01:00:00Z",
                  "voices": "brand_new_state",
                  "turns": [
                    {
                      "turnIndex": 0,
                      "text": "Hello",
                      "speaker": { "state": "future_voice_state", "voice": "v1", "name": "Sam", "isOwner": false }
                    }
                  ]
                }
              ],
              "wordless": {
                "blockedBy": "disk_full",
                "gatheringSeconds": 2.0,
                "queuedSeconds": 0.0,
                "writingSeconds": 0.0,
                "waitingSince": "2026-12-25T00:50:00Z",
                "gaveUpSeconds": 0.0,
                "extraField": 123
              }
            }
        """.trimIndent()
        val decoded = LatestTurns.decode(raw)
        assertEquals(LatestTurns.Listening.Unknown, decoded.passages.single().voices)
        assertEquals(LatestTurns.VoiceState.Unknown, decoded.passages.single().turns.single().speaker.state)
        assertEquals(LatestTurns.Wordless.Blocker.Unknown, decoded.wordless.blockedBy)

        val unknownBlockerJourney = SoundJourney.compute(
            status = PendantStatus(link = PendantLink.Held),
            hasPendant = true,
            wordless = decoded.wordless,
            isPaired = true,
            isComputerAway = false,
            nowMillis = java.time.Instant.parse("2026-12-25T00:52:00Z").toEpochMilli(),
            formatTime = { "00:50" },
        )
        assertEquals(SoundJourney.Standing.WordsLate("00:50"), unknownBlockerJourney.standing)
    }

    @Test fun speakerNamesAndPassageLineCoalescingWork() {
        val owner = LatestTurns.Speaker(state = LatestTurns.VoiceState.Recognized, isOwner = true)
        val maybeOwner = LatestTurns.Speaker(state = LatestTurns.VoiceState.Guess, isOwner = true)
        val named = LatestTurns.Speaker(state = LatestTurns.VoiceState.Named, name = "Jordan", isOwner = false)
        val maybeNamed = LatestTurns.Speaker(state = LatestTurns.VoiceState.Guess, name = "Taylor", isOwner = false)
        val unnamed = LatestTurns.Speaker(state = LatestTurns.VoiceState.Unmatched, name = null, isOwner = false)

        assertEquals("You", owner.displayName)
        assertEquals("Maybe you", maybeOwner.displayName)
        assertEquals("Jordan", named.displayName)
        assertEquals("Maybe Taylor", maybeNamed.displayName)
        assertNull(unnamed.displayName)
        assertEquals("Unknown voice", unnamed.spokenName)
        assertEquals("Too short to identify", LatestTurns.Speaker(state = LatestTurns.VoiceState.TooShort).spokenName)
        assertEquals("Not identified yet", LatestTurns.Speaker(state = LatestTurns.VoiceState.Pending).spokenName)

        val passage = LatestTurns.Passage(
            jobId = "11111111-1111-1111-1111-111111111111",
            startAt = "2026-12-25T01:00:00Z",
            turns = listOf(
                LatestTurns.Turn(0, "Hi", owner),
                LatestTurns.Turn(1, "there", owner),
                LatestTurns.Turn(2, "!", owner),
                LatestTurns.Turn(3, "...", named),
                LatestTurns.Turn(4, "Next", owner),
            ),
        )
        assertEquals(listOf("Hi there!", "Next"), passage.lines.map { it.text })
    }

    @Test fun userVisibleCopyHasNoEmOrEnDashes() {
        val stepLines = HeyLifeSetup.Step.entries.flatMap { listOfNotNull(it.line, it.fixLabel) }
        val standingLines = listOf(
            SoundJourney.Standing.CaughtUp,
            SoundJourney.Standing.Paused,
            SoundJourney.Standing.GaveUp(90_000L),
            SoundJourney.Standing.LeavingPendant,
            SoundJourney.Standing.Cooling,
            SoundJourney.Standing.LeavingPhone,
            SoundJourney.Standing.GettingWords,
            SoundJourney.Standing.WordsLate("09:15"),
            SoundJourney.Standing.WordsLate(null),
            SoundJourney.Standing.TranscriptionOff,
            SoundJourney.Standing.ComputerAway,
            SoundJourney.Standing.NotPaired,
            SoundJourney.Standing.PendantAway,
            SoundJourney.Standing.WaitingForSync,
            SoundJourney.Standing.BetweenSyncs,
            SoundJourney.Standing.UploadFailed,
            SoundJourney.Standing.Checking,
        ).map { it.words }

        for (line in stepLines + standingLines) {
            assertFalse("Unexpected dash in: $line", line.contains('—') || line.contains('–'))
        }
    }
}
