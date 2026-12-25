package com.ericedouard.life.thread

import com.ericedouard.life.answers.AnswerRecords
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.blocks.LinkHost
import com.ericedouard.life.blocks.SettingsBlockItem
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.answerRequestForOwner
import com.ericedouard.life.settings.PhonePage
import java.io.File
import java.time.Instant
import java.util.Collections
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests covering Order T2c (A033, A050, A052, A084, A095, A096, A258). */
class ThreadPolishT2cTest {
    private class MemoryRecords : AnswerRecords {
        val held = mutableMapOf<String, String>()
        var allowWrites = true
        override fun read(name: String): String? = held[name]
        override fun write(name: String, text: String): Boolean {
            if (!allowWrites) return false
            held[name] = text
            return true
        }
    }

    private fun readFixture(name: String) = File("../../../fixtures/wire/life/$name").readText()

    private fun testAnswers(client: MCPClient, store: FakeLife.Memory, records: AnswerRecords, scope: CoroutineScope) = Answers(
        { request, key, pairingId, onProgress -> LifeAPI(client, pairingId).answerRequestForOwner(request, key, onProgress) },
        records, { store.held?.pairingId }, scope,
        check = { OwnerCheck.Outcome.NotPassed("") }, unlock = { HostUnlock.Outcome.Cancelled }, pause = {},
    )

    private fun askLifeArguments(life: FakeLife): List<kotlinx.serialization.json.JsonObject> =
        life.bodies.filter { "\"ask_life\"" in it }
            .map { wireJson.parseToJsonElement(it).jsonObject["params"]!!.jsonObject["arguments"]!!.jsonObject }

    /** A084 — `LinkHost.matches` checks exact host/subdomain and `/path` boundaries, rejecting spoofs. */
    @Test fun linkHostMatchesHostAndPathAndRejectsSpoofs() {
        assertTrue(LinkHost.matches("https://www.paypal.com/pay", "paypal.com"))
        assertTrue(LinkHost.matches("https://paypal.me/pat", "paypal.me"))
        assertTrue(LinkHost.matches("https://google.com/maps/place/foo", "google.com/maps"))
        assertTrue(LinkHost.matches("https://google.com/maps", "google.com/maps"))

        assertFalse("Query string spoof must not match", LinkHost.matches("https://evil.example/?u=paypal.com", "paypal.com"))
        assertFalse("Suffix spoof must not match", LinkHost.matches("https://paypal.com.evil.io/pay", "paypal.com"))
        assertFalse("Path prefix spoof must not match", LinkHost.matches("https://google.com/mapsearch", "google.com/maps"))
        assertFalse("Non-http(s) scheme must not match", LinkHost.matches("javascript:paypal.com", "paypal.com"))

        assertEquals("PayPal", LinkHost.kindOf("https://paypal.me/pat").name)
        assertEquals("Google Maps", LinkHost.kindOf("https://maps.google.com/?q=bkk").name)
        assertEquals("example.org", LinkHost.kindOf("https://www.example.org/docs").name)
        assertEquals("E", LinkHost.kindOf("https://www.example.org/docs").letter)

        assertEquals("https://example.org/page", LinkHost.standaloneWebLink("  https://example.org/page  "))
        assertNull(LinkHost.standaloneWebLink("See https://example.org/page"))
        assertNull(LinkHost.standaloneWebLink("life:matter_0123456789ab"))
    }

    /** A095 — `LifeBlock.Settings` decodes optional `keys` and `offer` cleanly. */
    @Test fun settingsBlockDecodesKeysAndOffer() {
        val empty = LifeBlock.of("settings", "{}") as LifeBlock.Settings
        assertNull(empty.keys)
        assertNull(empty.offer)

        val withOffer = LifeBlock.of(
            "settings",
            """{"keys":["phone.appearance","quietHours"],"offer":{"key":"quiet","label":"Turn on quiet hours"}}""",
        ) as LifeBlock.Settings
        assertEquals(listOf("phone.appearance", "quietHours"), withOffer.keys)
        assertEquals(LifeBlock.Settings.Offer("quiet", "Turn on quiet hours"), withOffer.offer)

        val partialOffer = LifeBlock.of("settings", """{"keys":["a"],"offer":{"key":"only-key"}}""") as LifeBlock.Settings
        assertEquals(listOf("a"), partialOffer.keys)
        assertNull(partialOffer.offer)
    }

    /** A095 — `SettingsBlockItem.resolve` maps phone-only page keys to `PhonePage` destinations and keeps setting keys. */
    @Test fun settingsBlockResolvesPhonePagesAndSettingKeys() {
        val items = SettingsBlockItem.resolve(
            listOf(" permissions ", "connection", "diagnostics", "pair", "phone-backup", "   ", "quietHours"),
        )
        assertEquals(
            listOf(
                SettingsBlockItem.Phone(PhonePage.Permissions),
                SettingsBlockItem.Phone(PhonePage.Connection),
                SettingsBlockItem.Phone(PhonePage.Diagnostics),
                SettingsBlockItem.Phone(PhonePage.Pair),
                SettingsBlockItem.Phone(PhonePage.PhoneBackup),
                SettingsBlockItem.SettingKey("quietHours"),
            ),
            items,
        )
        assertEquals("Permissions", SettingsBlockItem.titleOf(PhonePage.Permissions))
        assertEquals("Connection", SettingsBlockItem.titleOf(PhonePage.Connection))
        assertEquals("Diagnostics", SettingsBlockItem.titleOf(PhonePage.Diagnostics))
        assertEquals("Backup", SettingsBlockItem.titleOf(PhonePage.PhoneBackup))
        assertEquals("Pair with your computer", SettingsBlockItem.titleOf(PhonePage.Pair))
    }

    /** A096 — `AppliedSettingTracker` persists atomically without 200-item eviction, checks write status, and isolates pairings. */
    @Test fun appliedSettingTrackerAppliesOnceWithoutEvictionAndRejectsFailedWrites() {
        val records = MemoryRecords()
        val first = AppliedSettingTracker(records)

        assertFalse(first.hasApplied("pairing-1", "ask-key-1"))
        // Failed persistence must return false and must NOT poison in-memory state.
        records.allowWrites = false
        assertFalse(first.markApplied("pairing-1", "ask-key-1"))
        assertFalse(first.hasApplied("pairing-1", "ask-key-1"))

        records.allowWrites = true
        assertTrue(first.markApplied("pairing-1", "ask-key-1"))
        assertTrue(first.hasApplied("pairing-1", "ask-key-1"))
        assertFalse("Second mark must never re-apply", first.markApplied("pairing-1", "ask-key-1"))
        assertFalse(first.markApplied("pairing-1", ""))
        assertFalse(first.markApplied("", "ask-key-2"))

        // Exceeding the old 200-item cap must NOT evict old keys or allow replay after restart.
        for (i in 0 until 250) {
            assertTrue(first.markApplied("pairing-1", "change-$i"))
        }
        val restarted = AppliedSettingTracker(records)
        assertTrue("Item 0 must survive >200 changes across restart", restarted.hasApplied("pairing-1", "change-0"))
        assertFalse(restarted.markApplied("pairing-1", "change-0"))
        assertTrue(restarted.hasApplied("pairing-1", "change-249"))
        assertTrue(restarted.hasApplied("pairing-1", "ask-key-1"))

        // Pairing change isolates cleanly.
        assertFalse(restarted.hasApplied("pairing-2", "change-0"))
        assertTrue(restarted.markApplied("pairing-2", "change-0"))

        // Failed clear leaves state intact; successful clear resets it.
        records.allowWrites = false
        assertFalse(restarted.clear())
        assertTrue(restarted.hasApplied("pairing-2", "change-0"))
        records.allowWrites = true
        assertTrue(restarted.clear())
        assertFalse(restarted.hasApplied("pairing-2", "change-0"))

        assertTrue(AppliedSettingTracker.replyHasSettingAct("""{"kind":"reply","acts":[{"kind":"setting"}]}"""))
        assertFalse(AppliedSettingTracker.replyHasSettingAct("""{"kind":"reply","acts":[{"kind":"done"}]}"""))
        assertFalse(AppliedSettingTracker.replyHasSettingAct("not json"))
    }

    /** A096 — `ThreadModel` refreshes settings only on a guarded `AskResult.Reply`, and marks applied only once refresh succeeds. */
    @Test fun threadModelAppliesSettingActOnlyOnGuardedSuccessfulReply() = runBlocking {
        FakeLife().use { life ->
            val creds = life.pair()
            val store = FakeLife.Memory(creds)
            val client = MCPClient(store)
            val records = MemoryRecords()
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            try {
                var refreshShouldSucceed = false
                val refreshCalls = Collections.synchronizedList(mutableListOf<String>())
                var refreshDone = CompletableDeferred<Unit>()
                var nextAskReply = """{"kind":"reply","entry":1,"text":"Switched.","refs":[],"acts":[{"kind":"setting"}]}"""
                life.answer = { tool ->
                    if (tool == "ask_life") nextAskReply else readFixture("read_life_conversation.json")
                }

                val model = ThreadModel(
                    api = { store.held?.let { LifeAPI(client, it.pairingId) } },
                    answers = testAnswers(client, store, records, scope),
                    scope = scope,
                    records = records,
                    pause = {},
                    onSettingChanged = { pairingId ->
                        refreshCalls += pairingId
                        val ok = refreshShouldSucceed
                        refreshDone.complete(Unit)
                        ok
                    },
                )

                // Case A: failed settings refresh must NOT consume the apply-once marker.
                assertNotNull(model.ask("Turn on dark mode", key = "setting-key-1"))
                refreshDone.await()
                delay(50)
                assertEquals(listOf(creds.pairingId), refreshCalls.toList())
                assertFalse(AppliedSettingTracker(records).hasApplied(creds.pairingId, "setting-key-1"))

                // Case B: retry with succeeding refresh marks durably and blocks replay.
                refreshShouldSucceed = true
                refreshDone = CompletableDeferred()
                nextAskReply = """{"kind":"reply","entry":2,"text":"Switched.","refs":[],"acts":[{"kind":"setting"}]}"""
                assertNotNull(model.ask("Turn on dark mode again", key = "setting-key-1"))
                refreshDone.await()
                var waited = 0
                while (!AppliedSettingTracker(records).hasApplied(creds.pairingId, "setting-key-1") && waited < 100) {
                    delay(20)
                    waited += 1
                }
                assertEquals(2, refreshCalls.size)
                assertTrue(AppliedSettingTracker(records).hasApplied(creds.pairingId, "setting-key-1"))

                // Replayed same key must not call onSettingChanged again.
                assertNotNull(model.ask("Replay", key = "setting-key-1"))
                waited = 0
                while (askLifeArguments(life).size < 3 && waited < 250) {
                    delay(20)
                    waited += 1
                }
                delay(50)
                assertEquals(2, refreshCalls.size)

                // Case C: error reply carrying a setting act must NOT trigger refresh.
                nextAskReply = """{"kind":"error","what":"Nope","acts":[{"kind":"setting"}]}"""
                assertNotNull(model.ask("Error ask", key = "setting-key-err"))
                waited = 0
                while (model.entries.none { it.key == "setting-key-err" && it.phase == ThreadEntry.Phase.Failed } && waited < 250) {
                    delay(20)
                    waited += 1
                }
                delay(50)
                assertEquals(2, refreshCalls.size)
                assertFalse(AppliedSettingTracker(records).hasApplied(creds.pairingId, "setting-key-err"))

                // Case D: pairing switch before reply arrives drops the setting act completely.
                val differentCreds = creds.copy(pairingId = "other-pairing-id")
                life.answer = { tool ->
                    if (tool == "ask_life") {
                        store.held = differentCreds
                        """{"kind":"reply","entry":3,"text":"Old reply","refs":[],"acts":[{"kind":"setting"}]}"""
                    } else readFixture("read_life_conversation.json")
                }
                assertNotNull(model.ask("Stale pairing ask", key = "setting-key-stale"))
                waited = 0
                while (askLifeArguments(life).size < 5 && waited < 250) {
                    delay(20)
                    waited += 1
                }
                delay(50)
                assertEquals(2, refreshCalls.size)
                assertFalse(AppliedSettingTracker(records).hasApplied(creds.pairingId, "setting-key-stale"))
                assertFalse(AppliedSettingTracker(records).hasApplied(differentCreds.pairingId, "setting-key-stale"))
            } finally {
                scope.cancel()
            }
        }
    }

    /** A052 — `ThreadModel.ask` wires `screenContextFor` into the serialized `ask_life` request body. */
    @Test fun threadModelSerializesNormalizedScreenContextInAskLifeRequest() = runBlocking {
        FakeLife().use { life ->
            val store = FakeLife.Memory(life.pair())
            val client = MCPClient(store)
            val records = MemoryRecords()
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            try {
                life.answer = { tool ->
                    if (tool == "ask_life") """{"kind":"reply","entry":10,"text":"Got it.","refs":[]}"""
                    else readFixture("read_life_conversation.json")
                }
                val model = ThreadModel(
                    api = { store.held?.let { LifeAPI(client, it.pairingId) } },
                    answers = testAnswers(client, store, records, scope),
                    scope = scope,
                    records = records,
                    pause = {},
                )

                val longTitle = " " + "x".repeat(650) + " "
                assertNotNull(
                    model.ask(
                        "What is this?",
                        from = AskedFrom(open = "  matter_0123456789ab  ", tab = "  life  ", title = longTitle),
                        key = "screen-key-1",
                    ),
                )
                assertNotNull(
                    model.ask(
                        "Plain ask",
                        from = AskedFrom(open = "   ", tab = "", title = "  "),
                        key = "screen-key-2",
                    ),
                )

                var waited = 0
                while (askLifeArguments(life).size < 2 && waited < 250) {
                    delay(20)
                    waited += 1
                }
                val sent = askLifeArguments(life)
                assertEquals(2, sent.size)

                val firstScreen = sent[0]["screen"]!!.jsonObject
                assertEquals("matter_0123456789ab", firstScreen["open"]!!.jsonPrimitive.content)
                assertEquals("life", firstScreen["tab"]!!.jsonPrimitive.content)
                assertEquals(500, firstScreen["title"]!!.jsonPrimitive.content.length)

                val secondScreen = sent[1]["screen"]
                assertTrue("Blank screen context must be omitted or null", secondScreen == null || secondScreen is JsonNull)
            } finally {
                scope.cancel()
            }
        }
    }

    /** A033 — `threadEntryLoadState` keeps the loading indicator active on empty and populated timelines until a read lands. */
    @Test fun threadEntryLoadStateHandlesEmptyAndPopulatedTimelines() {
        val wanted = EntryToShow(id = 42, pagesRead = 0)
        assertEquals(EntryLoadState.Idle, threadEntryLoadState(null, emptyList(), pagesRead = 0))
        assertEquals(EntryLoadState.Loading, threadEntryLoadState(wanted, emptyList(), pagesRead = 0))
        assertEquals(EntryLoadState.NotFound, threadEntryLoadState(wanted, emptyList(), pagesRead = 1))

        val other = ThreadTimeline.Line.Turn(
            entry = ThreadEntry(id = "row-7", at = Instant.EPOCH, phase = ThreadEntry.Phase.Answered, entry = 7, words = "Hi", answer = "Hey"),
            origin = null,
            response = null,
            day = null,
        )
        assertEquals(EntryLoadState.Loading, threadEntryLoadState(wanted, listOf(other), pagesRead = 0))
        assertEquals(EntryLoadState.NotFound, threadEntryLoadState(wanted, listOf(other), pagesRead = 1))

        val target = ThreadTimeline.Line.Turn(
            entry = ThreadEntry(id = "row-42", at = Instant.EPOCH, phase = ThreadEntry.Phase.Answered, entry = 42, words = "Target", answer = "Here"),
            origin = null,
            response = null,
            day = null,
        )
        assertEquals(EntryLoadState.Found("row-42"), threadEntryLoadState(wanted, listOf(other, target), pagesRead = 0))
        assertEquals(EntryLoadState.Found("row-42"), threadEntryLoadState(wanted, listOf(target), pagesRead = 1))
    }

    /** A258 — While adding to a request, the original request row stays pinned at the top. */
    @Test fun threadScrollKeepsOriginalRequestPinnedWhileAdding() {
        var state = ThreadScrollState().jumped(Jump.Target.Pin("req-1"))
        assertEquals("req-1", state.pinned("req-1"))

        // Follow-up added while req-1 is active: req-1 stays pinned instead of swapping to req-2.
        state = state.jumped(Jump.Target.Pin("req-2", isAdding = true))
        assertEquals("req-1", state.pinned("req-2", isAdding = true))
        assertEquals("req-1", pinRowFor("req-2", isAdding = true, ThreadScrollState.Mode.Pinned("req-1")))

        // Normal new ask (not adding) pins the new ask as usual.
        state = state.jumped(Jump.Target.Pin("req-3", isAdding = false))
        assertEquals("req-3", state.pinned("req-3"))

        // Dragging away and resting releases the pin cleanly.
        state = state.seen(isAtBottom = false).dragged().rested()
        assertNull(state.pinned("req-3", isAdding = true))
    }

    /** A052 — `screenContextFor` trims/caps titles at 500 chars and omits empty context. */
    @Test fun screenContextForCapsTitleAndDropsEmptyContext() {
        assertNull(screenContextFor(null, "  ", ""))
        val longTitle = "a".repeat(650)
        val ctx = screenContextFor(open = "matter_0123456789ab", tab = "life", title = longTitle)
        assertNotNull(ctx)
        assertEquals("matter_0123456789ab", ctx?.open)
        assertEquals("life", ctx?.tab)
        assertEquals(500, ctx?.title?.length)
    }
}
