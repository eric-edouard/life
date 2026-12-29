package com.ericedouard.life.pendant

import com.ericedouard.life.onboarding.SetupPage
import com.ericedouard.life.onboarding.SetupWalk
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReportedPendantTest {
    private val now = 1_800_000_000_000L

    private fun report(
        isAskingPhone: Boolean? = false,
        platform: ReportedPendant.Platform = ReportedPendant.Platform.Ios,
        recording: String = "recording",
        connection: String = "ready",
        ageMillis: Long = 0L,
    ) = ReportedPendant(
        batteryPercent = 72,
        charging = "unverified",
        connection = connection,
        isAskingPhone = isAskingPhone,
        knownAtMillis = now - ageMillis,
        linkedPlatform = platform,
        recording = recording,
        recordingKnownAtMillis = now - ageMillis,
    )

    @Test fun placeFollowsThreeRulesAndNeverGivesElsewhereForUnknownAskingPhone() {
        val other = report(isAskingPhone = false)
        val self = report(isAskingPhone = true)
        val unknown = report(isAskingPhone = null)

        // Rule 1: connected here always wins (including Omi resting between syncs).
        assertEquals(
            ReportedPendant.Place.Here,
            ReportedPendant.place(ReportedPendant.Viewer.Android, isConnectedHere = true, hasKnownPendant = true, reported = other),
        )
        assertTrue(PendantLink.Resting.isConnectedHere)
        assertTrue(PendantLink.Copying.isConnectedHere)
        assertTrue(PendantLink.Held.isConnectedHere)
        assertFalse(PendantLink.Away.isConnectedHere)

        // Rule 2: not connected here, another paired phone holds it -> Elsewhere, even if this phone remembers a pendant.
        assertEquals(
            ReportedPendant.Place.Elsewhere(other),
            ReportedPendant.place(ReportedPendant.Viewer.Android, isConnectedHere = false, hasKnownPendant = false, reported = other),
        )
        assertEquals(
            ReportedPendant.Place.Elsewhere(other),
            ReportedPendant.place(ReportedPendant.Viewer.Android, isConnectedHere = false, hasKnownPendant = true, reported = other),
        )

        // Unknown asking phone never gives Elsewhere on a phone.
        assertEquals(
            ReportedPendant.Place.None,
            ReportedPendant.place(ReportedPendant.Viewer.Android, isConnectedHere = false, hasKnownPendant = false, reported = unknown),
        )
        assertEquals(
            ReportedPendant.Place.Here,
            ReportedPendant.place(ReportedPendant.Viewer.Android, isConnectedHere = false, hasKnownPendant = true, reported = unknown),
        )

        // This phone is the holder (disconnected): today's behaviour.
        assertEquals(
            ReportedPendant.Place.Here,
            ReportedPendant.place(ReportedPendant.Viewer.Android, isConnectedHere = false, hasKnownPendant = true, reported = self),
        )
        assertEquals(
            ReportedPendant.Place.None,
            ReportedPendant.place(ReportedPendant.Viewer.Android, isConnectedHere = false, hasKnownPendant = false, reported = self),
        )

        // Rule 3: no report -> today's behaviour.
        assertEquals(
            ReportedPendant.Place.None,
            ReportedPendant.place(ReportedPendant.Viewer.Android, isConnectedHere = false, hasKnownPendant = false, reported = null),
        )
        assertEquals(
            ReportedPendant.Place.Here,
            ReportedPendant.place(ReportedPendant.Viewer.Android, isConnectedHere = false, hasKnownPendant = true, reported = null),
        )
    }

    @Test fun namesAndWordsMatchEveryViewerAndPlatform() {
        assertEquals("Linked to your iPhone", report(platform = ReportedPendant.Platform.Ios).linkedLine(ReportedPendant.Viewer.Android))
        assertEquals("Linked to your other phone", report(platform = ReportedPendant.Platform.Android).linkedLine(ReportedPendant.Viewer.Android))
        assertEquals("Linked to your other phone", report(platform = ReportedPendant.Platform.Unknown).linkedLine(ReportedPendant.Viewer.Android))
        assertEquals("Linked to your other iPhone", report(platform = ReportedPendant.Platform.Ios).linkedLine(ReportedPendant.Viewer.Iphone))
        assertEquals("Linked to your Android phone", report(platform = ReportedPendant.Platform.Android).linkedLine(ReportedPendant.Viewer.Iphone))
        assertEquals("Linked to your iPhone", report(platform = ReportedPendant.Platform.Ios).linkedLine(ReportedPendant.Viewer.Mac))

        assertEquals(
            "Still linked to your iPhone. If you no longer have that phone, remove it in Connected apps.",
            report(platform = ReportedPendant.Platform.Ios).stillLinkedLine(ReportedPendant.Viewer.Android),
        )
        assertEquals("Pair a pendant here", ReportedPendant.pairHereTitle(ReportedPendant.Viewer.Android))
        assertNull(ReportedPendant.pairHereTitle(ReportedPendant.Viewer.Mac))

        // State line never shows a start time and never repeats "at".
        val utc = ZoneOffset.UTC
        val todayNow = Instant.parse("2026-12-28T19:30:00Z").toEpochMilli()
        val todayEarlier = Instant.parse("2026-12-28T19:10:00Z").toEpochMilli()
        val yesterday = Instant.parse("2026-12-27T19:10:00Z").toEpochMilli()
        val beforeMidnight = Instant.parse("2026-12-27T23:59:00Z").toEpochMilli()
        val afterMidnight = Instant.parse("2026-12-28T00:00:00Z").toEpochMilli()

        val liveRec = report(recording = "recording").facts(now)
        assertEquals("Recording", ReportedPendant.stateLine(liveRec, todayNow, utc, Locale.UK, is24Hour = true))
        val livePaused = report(recording = "paused").facts(now)
        assertEquals("Paused", ReportedPendant.stateLine(livePaused, todayNow, utc, Locale.UK, is24Hour = true))
        assertEquals("Recording status unknown", ReportedPendant.stateLine(null, todayNow, utc, Locale.UK, is24Hour = true))

        // Today: 24h & 12h.
        val todayOld = ReportedPendant(
            connection = "disconnected", isAskingPhone = false, knownAtMillis = todayEarlier,
            linkedPlatform = ReportedPendant.Platform.Ios, recording = "recording", recordingKnownAtMillis = todayEarlier,
        ).facts(todayNow)
        assertEquals(
            "Was recording at 19:10",
            ReportedPendant.stateLine(todayOld, todayNow, utc, Locale.UK, is24Hour = true),
        )
        assertEquals(
            "Was recording at 7:10 PM",
            ReportedPendant.stateLine(todayOld, todayNow, utc, Locale.US, is24Hour = false),
        )

        // Yesterday: 24h & 12h.
        val yesterdayOld = ReportedPendant(
            connection = "disconnected", isAskingPhone = false, knownAtMillis = yesterday,
            linkedPlatform = ReportedPendant.Platform.Ios, recording = "recording", recordingKnownAtMillis = yesterday,
        ).facts(todayNow)
        assertEquals(
            "Was recording on 27 Dec at 19:10",
            ReportedPendant.stateLine(yesterdayOld, todayNow, utc, Locale.UK, is24Hour = true),
        )
        assertEquals(
            "Was recording on Dec 27 at 7:10 PM",
            ReportedPendant.stateLine(yesterdayOld, todayNow, utc, Locale.US, is24Hour = false),
        )

        // Midnight boundary: 23:59 yesterday vs 00:00 today.
        val beforeMid = ReportedPendant(
            connection = "disconnected", isAskingPhone = false, knownAtMillis = beforeMidnight,
            linkedPlatform = ReportedPendant.Platform.Ios, recording = "paused", recordingKnownAtMillis = beforeMidnight,
        ).facts(todayNow)
        assertEquals(
            "Wasn’t recording on 27 Dec at 23:59",
            ReportedPendant.stateLine(beforeMid, todayNow, utc, Locale.UK, is24Hour = true),
        )
        assertEquals(
            "at 00:00",
            ReportedPendant.whenPhrase(afterMidnight, todayNow, utc, Locale.UK, is24Hour = true),
        )
        assertEquals(
            "at 12:00 AM",
            ReportedPendant.whenPhrase(afterMidnight, todayNow, utc, Locale.US, is24Hour = false),
        )

        // Battery phrasing: never repeats "at".
        assertEquals("82% at 19:10", "82% ${ReportedPendant.whenPhrase(todayEarlier, todayNow, utc, Locale.UK, is24Hour = true)}")
        assertEquals("82% on 27 Dec at 19:10", "82% ${ReportedPendant.whenPhrase(yesterday, todayNow, utc, Locale.UK, is24Hour = true)}")
    }

    @Test fun decodesLiveStatusEnvelope() {
        val json = """
            {"pendant":{"connection":"ready","recording":"recording","recordingKnownAt":"2026-10-14T10:00:00.000Z",
             "batteryPercent":45,"charging":"charging","knownAt":"2026-10-14T10:00:00.000Z",
             "linkedPlatform":"ios","isAskingPhone":false}}
        """.trimIndent()
        val decoded = ReportedPendant.decodeEnvelope(json)!!
        assertEquals(ReportedPendant.Platform.Ios, decoded.linkedPlatform)
        assertEquals(false, decoded.isAskingPhone)
        assertEquals(45, decoded.batteryPercent)
        assertNull(ReportedPendant.decodeEnvelope("""{"pendant":null}"""))
    }

    @Test fun setupWalkMarksPendantDoneWhenHeldElsewhere() {
        val walk = SetupWalk(
            list = SetupWalk.StepList.Steps(emptyList()),
            integrations = emptyList(),
            hasPendantHere = false,
            hasPendantElsewhere = true,
            hasNoPendant = false,
        )
        assertEquals(SetupWalk.Standing.Lit, walk.standing(SetupPage.Pendant))
        val withNoPendant = walk.copy(hasNoPendant = true)
        assertEquals(SetupWalk.Standing.Lit, withNoPendant.standing(SetupPage.Pendant))
    }

    @Test fun storeMakesZeroCallsWhileConnectedHere() = kotlinx.coroutines.test.runTest {
        var calls = 0
        val store = ReportedPendantStore(
            api = {
                calls += 1
                null
            },
            pairingId = { "pairing-a" },
        )
        store.refreshOnce(isConnectedHere = true)
        assertEquals(0, calls)
        store.refreshOnce(isConnectedHere = false)
        assertEquals(1, calls)
    }

    @Test fun effectiveNoPendantOnlyHidesWhenNobodyHoldsOne() {
        val now = 1_800_000_000_000L
        val elsewhere = ReportedPendant(
            batteryPercent = 80, charging = "unverified", connection = "ready",
            isAskingPhone = false, knownAtMillis = now, linkedPlatform = ReportedPendant.Platform.Ios,
            recording = "recording", recordingKnownAtMillis = now,
        )
        // A: Phone A holds pendant + shared noPendant true -> keeps pendant settings.
        assertFalse(ReportedPendant.isEffectiveNoPendant(hasNoPendant = true, place = ReportedPendant.Place.Here))
        // A: Phone B sees pendant elsewhere + shared noPendant true -> keeps pendant settings.
        assertFalse(ReportedPendant.isEffectiveNoPendant(hasNoPendant = true, place = ReportedPendant.Place.Elsewhere(elsewhere)))
        // A: Nobody holds a pendant -> hidden as today.
        assertTrue(ReportedPendant.isEffectiveNoPendant(hasNoPendant = true, place = ReportedPendant.Place.None))
        assertFalse(ReportedPendant.isEffectiveNoPendant(hasNoPendant = false, place = ReportedPendant.Place.None))
    }

    @Test fun settingsRouteOpensPendantSettingsAndHidesAddPendantWhenElsewhere() {
        // B: When pendant is held elsewhere, Pendant row opens Pendant settings (not pairing)
        // and "Add a pendant" is hidden even if state is None.
        assertEquals(
            com.ericedouard.life.settings.PendantSettingsRowAction.OpenSettings,
            com.ericedouard.life.settings.pendantSettingsRowAction(
                state = PendantState.Undecided, needsHim = false, isElsewhere = true,
            ),
        )
        assertEquals(
            com.ericedouard.life.settings.PendantSettingsRowAction.OpenSettings,
            com.ericedouard.life.settings.pendantSettingsRowAction(
                state = PendantState.None, needsHim = true, isElsewhere = true,
            ),
        )
        assertEquals(
            com.ericedouard.life.settings.PendantSettingsRowAction.OpenPairing,
            com.ericedouard.life.settings.pendantSettingsRowAction(
                state = PendantState.Undecided, needsHim = false, isElsewhere = false,
            ),
        )
        assertFalse(
            com.ericedouard.life.settings.showsAddPendantRow(
                state = PendantState.None, isElsewhere = true, hasBle = true,
            ),
        )
        assertTrue(
            com.ericedouard.life.settings.showsAddPendantRow(
                state = PendantState.None, isElsewhere = false, hasBle = true,
            ),
        )
    }

    @Test fun latestTurnsWithoutProgressDropsWritingWhileKeepingPassages() {
        // E: Out of reach drops live writing/queued progress and in-flight voice listening,
        // while keeping already-heard passages.
        val turns = com.ericedouard.life.settings.phone.LatestTurns(
            passages = listOf(
                com.ericedouard.life.settings.phone.LatestTurns.Passage(
                    jobId = "j1",
                    startAt = "2026-12-28T10:00:00Z",
                    voices = com.ericedouard.life.settings.phone.LatestTurns.Listening.Identifying,
                    turns = listOf(
                        com.ericedouard.life.settings.phone.LatestTurns.Turn(
                            turnIndex = 0,
                            text = "Hello",
                            speaker = com.ericedouard.life.settings.phone.LatestTurns.Speaker(isOwner = true),
                        ),
                    ),
                ),
            ),
            wordless = com.ericedouard.life.settings.phone.LatestTurns.Wordless(
                writingSeconds = 42.0,
                queuedSeconds = 15.0,
            ),
        )
        val stripped = turns.withoutProgress()
        assertEquals(0.0, stripped.wordless.writingSeconds, 0.0)
        assertEquals(0.0, stripped.wordless.queuedSeconds, 0.0)
        assertEquals(
            com.ericedouard.life.settings.phone.LatestTurns.Listening.Unknown,
            stripped.passages.first().voices,
        )
        assertEquals("Hello", stripped.passages.first().turns.first().text)
    }

    @Test fun storeRefreshesWhenPairingChangesAndClearsOldState() = kotlinx.coroutines.test.runTest {
        // C & H: Pairing change resets previous state and allows a fresh read on the new pairing.
        var currentPairing: String? = null
        var calls = 0
        val store = ReportedPendantStore(
            api = {
                calls += 1
                null
            },
            pairingId = { currentPairing },
        )
        store.refreshOnce(isConnectedHere = false)
        assertEquals(0, calls)
        currentPairing = "pairing-new"
        store.refreshOnce(isConnectedHere = false)
        assertEquals(1, calls)
        assertEquals("pairing-new", store.state.value.pairingId)
    }
}
