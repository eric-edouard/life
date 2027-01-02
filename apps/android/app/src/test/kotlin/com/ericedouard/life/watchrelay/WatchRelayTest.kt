package com.ericedouard.life.watchrelay

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.watch.WatchCard
import com.ericedouard.life.watch.WatchEvent
import com.ericedouard.life.watch.WatchRecordingGlance
import com.ericedouard.life.watch.WatchSnapshot
import com.ericedouard.life.watch.WatchWire
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.pendant.NearbyAccess
import com.ericedouard.life.pendant.OmiFacts
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.settings.PhoneSettings
import com.ericedouard.life.thread.ThreadPage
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
 * Pure JVM tests for Order W1a phone-side watch sync: snapshot encoding, sensitive-card redaction,
 * Hidden-in-Life suppression, sound throttling, monotonic sequence stamping, and unpair wipe.
 */
class WatchRelayTest {
    private fun makeCard(
        ref: String,
        title: String,
        optionsJson: String = """[{"id":"yes","label":"Send","outgoing":true}]""",
        draftJson: String? = """{"to":"Sam","text":"Draft secret message"}""",
        needsJson: String = "[]",
    ): RequestForOwner {
        val draftPart = draftJson?.let { ""","draft":$it""" }.orEmpty()
        val raw = """{"ref":"$ref","cardVersion":"v1","group":"your move","isWaitingOnOwner":true,"title":"$title","question":"Handle this?","asker":"Life","options":$optionsJson,"needs":$needsJson,"clips":[],"likelyPeople":[],"links":[]$draftPart}"""
        return LifeAPI.json.decodeFromString(raw)
    }

    private fun threadPage(cards: List<RequestForOwner>): ThreadPage = ThreadPage(
        entries = emptyList(),
        cards = cards.map { RequestThreadItem(ref = it.ref, state = RequestThreadItem.State.NEEDS_YOU, isOpen = true, card = it) },
    )

    @Test fun snapshotEncodingRedactsSensitiveCardsAndClipsDrafts() {
        val normal = makeCard("r1", "Reply to Sam", draftJson = """{"to":"Sam","text":"  Hello\u0000\nworld  "}""")
        val verify = makeCard(
            "r2",
            "Confirm transfer",
            optionsJson = """[{"id":"ok","label":"Confirm","verifiesOwner":true}]""",
            draftJson = """{"to":"Bank","text":"PIN 9999"}""",
        )
        val unlock = makeCard(
            "r3",
            "Unlock Mac",
            optionsJson = """[{"id":"u","label":"Unlock","unlocksHost":true}]""",
            draftJson = """{"to":"Mac","text":"Sensitive body"}""",
        )
        val signIn = makeCard(
            "r4",
            "Sign in to example.com",
            optionsJson = """[{"id":"s","label":"Sign in","signsIn":true}]""",
            draftJson = """{"to":"Site","text":"Account details"}""",
        )

        val result = WatchSnapshotBuilder.cardsOf(
            page = threadPage(listOf(normal, verify, unlock, signIn)),
            readAtMillis = 1_000_000L,
            showsHiddenInLife = false,
        )
        assertNotNull(result)
        val (readAt, count, cards) = result!!
        assertEquals(1_000_000L, readAt)
        assertEquals(4, count)

        assertFalse(cards[0].isSensitive)
        assertTrue(cards[0].hasDraft)
        assertEquals("Hello world", cards[0].draftPreview)

        for (sensitive in cards.drop(1)) {
            assertTrue("Expected sensitive card ${sensitive.ref}", sensitive.isSensitive)
            assertFalse("Sensitive card must not advertise draft", sensitive.hasDraft)
            assertNull("Sensitive card draft must be redacted", sensitive.draftPreview)
        }

        val snapshot = WatchSnapshot(
            sequence = 42L,
            sentAtMillis = 1_000_500L,
            cardsReadAtMillis = readAt,
            waitingCount = count,
            cards = cards,
            nextEventReadAtMillis = readAt,
            nextEvent = WatchEvent("Standup", 2_000_000L, "Room B"),
            workReadAtMillis = readAt,
            working = listOf("Drafting reply"),
        )
        val encoded = snapshot.encode()
        assertFalse(encoded.contains("PIN 9999"))
        assertFalse(encoded.contains("Sensitive body"))
        assertFalse(encoded.contains("Account details"))
        assertEquals(snapshot, WatchSnapshot.decode(encoded))
    }

    @Test fun hiddenInLifeSuppressesWatchCardsAndClearContentDropsThem() = runBlocking {
        val prefs = FakePreferences()
        val sent = mutableListOf<WatchSnapshot>()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val relay = WatchRelay(
                prefs = prefs,
                transport = { raw -> WatchSnapshot.decode(raw)?.let { sent += it } },
                scope = scope,
                currentPairingId = { "pair-1" },
                now = { 10_000L },
            )
            val page = threadPage(listOf(makeCard("r1", "Hidden item")))

            // When Hidden in Life is active, cardsOf returns null and relay refuses to publish.
            assertNull(WatchSnapshotBuilder.cardsOf(page, 10_000L, showsHiddenInLife = true))
            relay.updateCards("pair-1", 10_000L, 1, listOf(WatchCard("r1", "Hidden")), showsHiddenInLife = true)
            relay.updateEvent("pair-1", 10_000L, WatchEvent("Secret", 20_000L), showsHiddenInLife = true)
            relay.updateWork("pair-1", 10_000L, listOf("Hidden work"), showsHiddenInLife = true)
            delay(20)
            assertTrue(sent.isEmpty())

            // Publish normal cards + recording, then clearContent keeps recording while dropping cards/event/work.
            relay.updateRecording(WatchRecordingGlance(connected = true, statusHeadline = "Synced"))
            relay.updateCards("pair-1", 10_000L, 1, listOf(WatchCard("r1", "Visible")), showsHiddenInLife = false)
            delay(20)
            assertEquals(1, sent.last().waitingCount)
            assertNotNull(sent.last().recording)

            relay.clearContent()
            delay(20)
            assertFalse(sent.last().cleared)
            assertEquals(0, sent.last().waitingCount)
            assertTrue(sent.last().cards.isEmpty())
            assertNotNull(sent.last().recording)
        } finally {
            scope.cancel()
        }
    }

    @Test fun relayDeduplicatesThrottlesSoundStampsMonotonicSequenceAndWipesOnUnpair() = runBlocking {
        val prefs = FakePreferences()
        val sent = mutableListOf<WatchSnapshot>()
        var clock = 100_000L
        var activePairing: String? = "pair-1"
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val relay = WatchRelay(
                prefs = prefs,
                transport = { raw -> WatchSnapshot.decode(raw)?.let { sent += it } },
                scope = scope,
                currentPairingId = { activePairing },
                now = { clock },
            )
            val base = WatchRecordingGlance(
                connected = true,
                microphone = WatchRecordingGlance.Microphone.Recording,
                reportedAtMillis = 100_000L,
                currentUntilMillis = 400_000L,
                battery = 82,
                batteryCurrentUntilMillis = 900_000L,
                heard = WatchRecordingGlance.Heard(WatchRecordingGlance.Sound.Quiet, 100_000L),
            )
            relay.updateRecording(base)
            // Identical update is deduplicated.
            relay.updateRecording(base)
            // Sound-only flip 10 s later is throttled (< 60 s).
            clock += 10_000L
            relay.updateRecording(base.copy(heard = WatchRecordingGlance.Heard(WatchRecordingGlance.Sound.Hearing, clock)))
            delay(20)
            assertEquals(1, sent.size)

            // Sound-only flip after 60 s goes through.
            clock += 60_000L
            relay.updateRecording(base.copy(heard = WatchRecordingGlance.Heard(WatchRecordingGlance.Sound.Hearing, clock)))
            delay(20)
            assertEquals(2, sent.size)
            assertTrue(sent[1].sequence > sent[0].sequence)

            // Stale pairing card push is ignored.
            relay.updateCards("other-pair", clock, 2, listOf(WatchCard("x", "Other")), showsHiddenInLife = false)
            delay(20)
            assertEquals(2, sent.size)

            // Unpair pushes explicit cleared = true with strictly higher sequence.
            activePairing = null
            clock += 1_000L
            relay.clear()
            delay(20)
            assertEquals(3, sent.size)
            assertTrue(sent[2].cleared)
            assertTrue(sent[2].sequence > sent[1].sequence)
            assertNull(sent[2].recording)
            assertTrue(sent[2].cards.isEmpty())

            // While unpaired, recording updates send nothing.
            relay.updateRecording(base)
            delay(20)
            assertEquals(3, sent.size)

            // Sequence persists across WatchRelay restarts so new wipes always beat old ones.
            val restarted = WatchRelay(
                prefs = prefs,
                transport = { raw -> WatchSnapshot.decode(raw)?.let { sent += it } },
                scope = scope,
                currentPairingId = { null },
                now = { 1L }, // even if wall clock went backward
            )
            restarted.clear()
            delay(20)
            assertEquals(4, sent.size)
            assertTrue(sent[3].sequence > sent[2].sequence)
        } finally {
            scope.cancel()
        }
    }

    @Test fun recordingBuilderAndFreshnessAndToggleMatchWatchRules() {
        val now = 1_000_000L
        val status = PendantStatus(
            syncing = true,
            link = PendantLink.Held,
            omi = OmiFacts(copiedAt = now - 60_000L, battery = 15, isCharging = false, batteryAt = now - 60_000L),
            recording = RecordingState.Recording,
        )
        val glance = WatchSnapshotBuilder.recordingOf(
            status = status,
            hasPendant = true,
            isSyncOn = true,
            access = NearbyAccess.Allowed,
            settings = PhoneSettings(),
            nowMillis = now,
            clock = { "14:00" },
        )
        assertTrue(glance.connected)
        assertEquals(WatchRecordingGlance.Microphone.Recording, glance.microphone)
        assertEquals("Recording", glance.headline(now))
        assertEquals("15%", glance.batteryLine(now))
        assertTrue(glance.batteryIsLow(now))
        assertEquals(WatchRecordingGlance.Request.Pause, glance.toggle(now))

        // Past currentUntilMillis: reading degrades honestly to LastKnown and low-battery flag clears when stale.
        val later = now + 20 * 60_000L
        assertEquals("Last known: Recording", glance.headline(later))
        assertEquals("Last 15%", glance.batteryLine(later))
        assertFalse(glance.batteryIsLow(later))

        // Pending pause blocks blind toggle and shows "Pausing…".
        val asking = WatchSnapshotBuilder.recordingOf(
            status = status.copy(recording = RecordingState.Asked(toRecord = false)),
            hasPendant = true,
            isSyncOn = true,
            access = NearbyAccess.Allowed,
            settings = PhoneSettings(),
            nowMillis = now,
            clock = { "14:00" },
        )
        assertEquals("Pausing…", asking.headline(now))
        assertNull(asking.toggle(now))
    }

    @Test fun freshnessHeartbeatRefreshesReadAtAndClearContentPropagatesNullTransition() = runBlocking {
        val prefs = FakePreferences()
        val sent = mutableListOf<WatchSnapshot>()
        var clock = 1_000_000L
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val relay = WatchRelay(
                prefs = prefs,
                transport = { raw -> WatchSnapshot.decode(raw)?.let { sent += it } },
                scope = scope,
                currentPairingId = { "pair-1" },
                now = { clock },
                ioDispatcher = Dispatchers.Unconfined,
            )

            // Initial empty waiting list sets cardsReadAtMillis != null.
            relay.updateCards("pair-1", clock, 0, emptyList(), showsHiddenInLife = false)
            assertEquals(1, sent.size)
            assertEquals(1_000_000L, sent[0].cardsReadAtMillis)

            // Re-read 10 min later with identical empty list is deduplicated (< STALE_AFTER_MILLIS / 2).
            clock += 10 * 60_000L
            relay.updateCards("pair-1", clock, 0, emptyList(), showsHiddenInLife = false)
            assertEquals(1, sent.size)

            // Re-read 35 min after last sent (>= STALE_AFTER_MILLIS / 2) pushes freshness heartbeat!
            clock = 1_000_000L + 35 * 60_000L
            relay.updateCards("pair-1", clock, 0, emptyList(), showsHiddenInLife = false)
            assertEquals(2, sent.size)
            assertEquals(clock, sent[1].cardsReadAtMillis)

            // clearContent() on an already-empty list still pushes because cardsReadAtMillis transitions non-null -> null!
            clock += 1_000L
            relay.clearContent()
            assertEquals(3, sent.size)
            assertNull(sent[2].cardsReadAtMillis)
        } finally {
            scope.cancel()
        }
    }
}
