package com.ericedouard.life.pendant

import com.ericedouard.life.onboarding.SetupPage
import com.ericedouard.life.onboarding.SetupWalk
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

        // State line never shows a start time.
        val liveRec = report(recording = "recording").facts(now)
        assertEquals("Recording", ReportedPendant.stateLine(liveRec) { "2:24 PM" })
        val livePaused = report(recording = "paused").facts(now)
        assertEquals("Paused", ReportedPendant.stateLine(livePaused) { "2:24 PM" })
        val oldRec = report(recording = "recording", ageMillis = ReportedPendant.OVERDUE_AFTER_MILLIS + 60_000L).facts(now)
        assertEquals("Was recording at 2:24 PM", ReportedPendant.stateLine(oldRec) { "2:24 PM" })
        val oldPaused = report(recording = "paused", ageMillis = ReportedPendant.OVERDUE_AFTER_MILLIS + 60_000L).facts(now)
        assertEquals("Wasn’t recording at 2:24 PM", ReportedPendant.stateLine(oldPaused) { "2:24 PM" })
        assertEquals("Recording status unknown", ReportedPendant.stateLine(null) { "2:24 PM" })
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

    @Test fun noReadsWhileConnectedHere() {
        assertFalse(ReportedPendant.shouldRead(isConnectedHere = true))
        assertTrue(ReportedPendant.shouldRead(isConnectedHere = false))
    }
}
