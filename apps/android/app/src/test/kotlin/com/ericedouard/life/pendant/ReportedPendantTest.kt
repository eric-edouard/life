package com.ericedouard.life.pendant

import com.ericedouard.life.onboarding.SetupPage
import com.ericedouard.life.onboarding.SetupWalk
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale
import kotlinx.coroutines.launch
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

    @Test fun storeMakesZeroCallsWhileConnectedHere() = kotlinx.coroutines.runBlocking {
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

    @Test fun storeRefreshesWhenPairingChangesAndClearsOldState() = kotlinx.coroutines.runBlocking {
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

    @Test fun storeSightingTimestampComparisonCoversEveryRaceAndRelaunch() = kotlinx.coroutines.runBlocking {
        val prefs = InMemoryPrefs()
        val t1 = 1_800_000_000_000L // Phone A's sighting
        val t2 = t1 + 60_000L       // Phone B connects locally
        val t3 = t1 + 120_000L      // Phone B disconnects (out of reach)
        val t4 = t1 + 300_000L      // Pendant later moved back to Phone A

        val fromPhoneA = ReportedPendant(
            batteryPercent = 80, charging = "unverified", connection = "ready",
            isAskingPhone = false, knownAtMillis = t1, linkedPlatform = ReportedPendant.Platform.Ios,
            recording = "recording", recordingKnownAtMillis = t1,
        )
        val backOnPhoneA = ReportedPendant(
            batteryPercent = 75, charging = "unverified", connection = "ready",
            isAskingPhone = false, knownAtMillis = t4, linkedPlatform = ReportedPendant.Platform.Ios,
            recording = "recording", recordingKnownAtMillis = t4,
        )

        // 1. Sequence (a): Phone B connects (t2), disconnects (t3) before computer gets B's sighting;
        //    B opens app and a NEW read still returns Phone A's older sighting (t1 < t3).
        //    Must NOT silence B, both in foreground and after background relaunch.
        val phoneB = ReportedPendantStore(
            api = { object : ReportedPendantReader { override suspend fun read() = fromPhoneA } },
            pairingId = { "pairing-a" },
            prefs = prefs,
        )
        phoneB.noteLocalConnection(nowMillis = t2)
        phoneB.noteLocalConnection(nowMillis = t3)
        phoneB.refreshOnce(isConnectedHere = false)
        assertEquals(ReportedPendant.Place.Here, phoneB.state.value.place(isConnectedHere = false, hasKnownPendant = true))
        assertFalse(phoneB.isHeldElsewhere(isConnectedHere = false, hasKnownPendant = true))

        val phoneBRelaunched = ReportedPendantStore(
            api = { null },
            pairingId = { "pairing-a" },
            prefs = prefs,
        )
        assertFalse(phoneBRelaunched.isHeldElsewhere(isConnectedHere = false, hasKnownPendant = true))

        // 2. Real cross-dispatcher interleaving: hold client.read(), call noteLocalConnection on Dispatchers.Default, then release.
        //    The lock ensures refreshOnce sees t2 and never overwrites it with an older lastHere.
        val started = kotlinx.coroutines.CompletableDeferred<Unit>()
        val release = kotlinx.coroutines.CompletableDeferred<ReportedPendant?>()
        val inFlight = ReportedPendantStore(
            api = {
                object : ReportedPendantReader {
                    override suspend fun read(): ReportedPendant? {
                        started.complete(Unit)
                        return release.await()
                    }
                }
            },
            pairingId = { "pairing-a" },
            prefs = prefs,
        )
        val job = launch(kotlinx.coroutines.Dispatchers.IO) { inFlight.refreshOnce(isConnectedHere = false) }
        started.await()
        val connectJob = launch(kotlinx.coroutines.Dispatchers.Default) { inFlight.noteLocalConnection(nowMillis = t3) }
        connectJob.join()
        release.complete(fromPhoneA)
        job.join()
        assertEquals(t3, inFlight.state.value.lastConnectedHereAtMillis)
        assertEquals(ReportedPendant.Place.Here, inFlight.state.value.place(isConnectedHere = false, hasKnownPendant = true))
        assertFalse(inFlight.isHeldElsewhere(isConnectedHere = false, hasKnownPendant = true))

        // 2b. Forget clears lastConnectedHereAtMillis so an existing elsewhere sighting takes over immediately.
        inFlight.forgetLocalConnection()
        assertNull(inFlight.state.value.lastConnectedHereAtMillis)
        assertTrue(inFlight.state.value.place(isConnectedHere = false, hasKnownPendant = false) is ReportedPendant.Place.Elsewhere)
        assertTrue(inFlight.isHeldElsewhere(isConnectedHere = false, hasKnownPendant = false))

        // 3. Pendant later moves back to Phone A (sighting t4 > t3): B becomes elsewhere and quiet again.
        val phoneBBack = ReportedPendantStore(
            api = { object : ReportedPendantReader { override suspend fun read() = backOnPhoneA } },
            pairingId = { "pairing-a" },
            prefs = prefs,
        )
        phoneBBack.refreshOnce(isConnectedHere = false)
        assertTrue(phoneBBack.state.value.place(isConnectedHere = false, hasKnownPendant = true) is ReportedPendant.Place.Elsewhere)
        assertTrue(phoneBBack.isHeldElsewhere(isConnectedHere = false, hasKnownPendant = true))
        val phoneBQuietRelaunch = ReportedPendantStore(
            api = { null },
            pairingId = { "pairing-a" },
            prefs = prefs,
        )
        assertTrue(phoneBQuietRelaunch.isHeldElsewhere(isConnectedHere = false, hasKnownPendant = true))

        // 4. Phone WITHOUT the pendant stays quiet on read & relaunch, and pure reads never mutate prefs.
        val prefsC = InMemoryPrefs()
        val phoneC = ReportedPendantStore(
            api = { object : ReportedPendantReader { override suspend fun read() = fromPhoneA } },
            pairingId = { "pairing-a" },
            prefs = prefsC,
        )
        phoneC.refreshOnce(isConnectedHere = false)
        val phoneCRelaunched = ReportedPendantStore(
            api = { null },
            pairingId = { "pairing-a" },
            prefs = prefsC,
        )
        val writesBefore = prefsC.writes
        assertTrue(phoneCRelaunched.isHeldElsewhere(isConnectedHere = false, hasKnownPendant = false))
        assertFalse(phoneCRelaunched.isHeldElsewhere(isConnectedHere = true, hasKnownPendant = false))
        assertEquals(writesBefore, prefsC.writes)

        // 5. Unpair (clearPairing) clears persisted state cleanly.
        phoneCRelaunched.clearPairing()
        assertFalse(phoneCRelaunched.isHeldElsewhere(isConnectedHere = false, hasKnownPendant = false))
    }

    private class InMemoryPrefs : android.content.SharedPreferences {
        private val map = mutableMapOf<String, Any?>()
        var writes = 0
        override fun getAll(): MutableMap<String, *> = map.toMutableMap()
        override fun getString(key: String?, defValue: String?): String? = map[key] as? String ?: defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? = defValues
        override fun getInt(key: String?, defValue: Int): Int = map[key] as? Int ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = map[key] as? Long ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = map[key] as? Float ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = map[key] as? Boolean ?: defValue
        override fun contains(key: String?): Boolean = map.containsKey(key)
        override fun registerOnSharedPreferenceChangeListener(listener: android.content.SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun unregisterOnSharedPreferenceChangeListener(listener: android.content.SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun edit(): android.content.SharedPreferences.Editor = object : android.content.SharedPreferences.Editor {
            private val pending = mutableMapOf<String, Any?>()
            private val removals = mutableSetOf<String>()
            override fun putString(key: String?, value: String?) = apply { if (key != null) pending[key] = value }
            override fun putStringSet(key: String?, values: MutableSet<String>?) = this
            override fun putInt(key: String?, value: Int) = apply { if (key != null) pending[key] = value }
            override fun putLong(key: String?, value: Long) = apply { if (key != null) pending[key] = value }
            override fun putFloat(key: String?, value: Float) = apply { if (key != null) pending[key] = value }
            override fun putBoolean(key: String?, value: Boolean) = apply { if (key != null) pending[key] = value }
            override fun remove(key: String?) = apply { if (key != null) removals.add(key) }
            override fun clear() = apply { map.clear() }
            override fun commit(): Boolean { apply(); return true }
            override fun apply() {
                writes += 1
                removals.forEach { map.remove(it) }
                map.putAll(pending)
            }
        }
    }
}
