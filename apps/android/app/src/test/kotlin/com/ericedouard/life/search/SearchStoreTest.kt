package com.ericedouard.life.search

import com.ericedouard.life.answers.Party
import com.ericedouard.life.messaging.ChatRow
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.thread.ThreadEntry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant

/** Unit tests for Android Global Search: local ranking/filtering, wire decoding, remote search merge & debounce/cancellation, error/offline fallback, and "Ask Life" handoff. */
class SearchStoreTest {
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name").readText()

    @Test fun sectionOrderFollowsOriginTab() {
        val fromLife = GlobalSearch.sectionOrder(Tab.Life)
        assertEquals(GlobalSearch.SectionKind.People, fromLife.first())
        assertTrue(GlobalSearch.SectionKind.Screen in fromLife)
        assertTrue(GlobalSearch.SectionKind.Settings in fromLife)

        val fromMessaging = GlobalSearch.sectionOrder(Tab.Messaging)
        assertEquals(listOf(GlobalSearch.SectionKind.Chats, GlobalSearch.SectionKind.Messages), fromMessaging.take(2))
        assertTrue(GlobalSearch.SectionKind.Screen in fromMessaging)
        assertFalse(GlobalSearch.SectionKind.Settings in fromMessaging)
    }

    @Test fun matchingFoldsCaseAndDiacriticsAndStripsMarkers() {
        val tokens = GlobalSearch.tokens("  Café Kyoto  ")
        assertEquals(listOf("cafe", "kyoto"), tokens)
        assertTrue(GlobalSearch.matches("Best cafe in KYOTO station", tokens))
        assertFalse(GlobalSearch.matches("Best tea in Osaka", tokens))
        assertFalse(GlobalSearch.matches("Kyoto", emptyList()))

        assertEquals("Meet at Kyoto station", GlobalSearch.plainSnippet("Meet at \u0002Kyoto\u0003 station"))

        val text = "Café in Kyoto, kyoto again"
        val found = GlobalSearch.matchRanges(text, listOf("kyoto", "cafe", "kyo")).map { text.substring(it) }
        assertEquals(listOf("Café", "Kyoto", "kyoto"), found)
        assertTrue(GlobalSearch.matchRanges(text, listOf("osaka")).isEmpty())

        val long = "We talked about the trains, the hotel, the weather and what to pack before Kyoto came up."
        val excerpt = GlobalSearch.excerpt(long, listOf("kyoto"))
        assertTrue(excerpt.startsWith("…") && excerpt.endsWith("before Kyoto came up."))
        assertTrue(excerpt.length < long.length)
        assertEquals("Kyoto is next", GlobalSearch.excerpt("Kyoto\nis next", listOf("kyoto")))
    }

    @Test fun decodesWireFixturesAndUnknownValues() {
        val phone = parsePhoneSearch(fixture("search_phone.json"))
        assertEquals(PhoneSearchReply.Tier.DEEP, phone.tier)
        assertEquals(PhoneSearchHit.Kind.TRANSCRIPT, phone.hits.first().kind)

        val screen = parsePhoneSearch(
            """{"tier":"fast","hits":[{"id":"screen-words:12","kind":"screen","title":"Safari · Kyoto train","snippet":"Kyoto station","at":"2026-12-10T10:00:00Z","appName":"Safari","screenRef":"screen-words:12"}]}""",
        )
        assertEquals(PhoneSearchReply.Tier.FAST, screen.tier)
        assertEquals(PhoneSearchHit.Kind.SCREEN, screen.hits.first().kind)
        assertEquals("Safari", screen.hits.first().appName)
        assertEquals("screen-words:12", screen.hits.first().screenRef)

        val future = parsePhoneSearch(
            """{"tier":"quantum","hits":[{"id":"x","kind":"future_kind","title":"T","snippet":"S","at":""}]}""",
        )
        assertEquals(PhoneSearchReply.Tier.UNKNOWN, future.tier)
        assertEquals(PhoneSearchHit.Kind.UNKNOWN, future.hits.first().kind)

        val chat = parseChatMessageSearch(fixture("search_chat_messages.json"))
        assertTrue(chat.hits.isNotEmpty())
    }

    @Test fun localSearchRanksNamedPeopleFirstAndFiltersByOrigin() {
        val people = listOf(
            Party(ref = "person:sam", name = "Sam", kind = Party.Kind.PERSON, line = "Met in Kyoto"),
            Party(ref = "person:kyoto", name = "Kyoto Clinic", kind = Party.Kind.ORGANIZATION, line = "Dentist"),
            Party(ref = "person:maya", name = "Maya", kind = Party.Kind.PERSON, line = "Lives in Osaka"),
        )
        val chats = listOf(
            chatRow("chat:whatsapp|1", "Ben", "Trains to Kyoto"),
            chatRow("chat:whatsapp|2", "Maya", "See you tomorrow"),
        )
        val entries = listOf(
            ThreadEntry(id = "e1", at = Instant.parse("2026-12-10T10:00:00Z"), phase = ThreadEntry.Phase.Answered, words = "Weather?", entry = 1, answer = "Sunny in Kyoto."),
            ThreadEntry(id = "e2", at = Instant.parse("2026-12-11T10:00:00Z"), phase = ThreadEntry.Phase.Answered, words = "Kyoto train times", entry = 2, answer = "Leaves at 09:00."),
        )

        val onLife = GlobalSearch.searchLocal("kyoto", Tab.Life, people, chats, null, entries)
        assertEquals(listOf("person:kyoto", "person:sam"), onLife.people.map { it.ref })
        assertEquals(listOf("chat:whatsapp|1"), onLife.chats.map { it.ref })
        assertEquals(listOf(2, 1), onLife.heldTurns.map { it.entry })

        // Settings are included on Life tab and omitted on Messaging tab.
        val settingsOnLife = GlobalSearch.searchLocal("updates", Tab.Life, emptyList(), emptyList(), null, emptyList())
        assertTrue(settingsOnLife.settings.any { it.title == "Updates" })
        val settingsOnMessaging = GlobalSearch.searchLocal("updates", Tab.Messaging, emptyList(), emptyList(), null, emptyList())
        assertTrue(settingsOnMessaging.settings.isEmpty())
    }

    @Test fun mergeTurnsDeduplicatesRemoteByServerEntryId() {
        val held = listOf(
            SearchTurn(id = "2", entry = 2, localId = "e2", title = "Kyoto train", detail = "09:00", at = null),
        )
        val remote = listOf(
            PhoneSearchHit(id = "t2", kind = PhoneSearchHit.Kind.LIFE_TURN, title = "Kyoto train", snippet = "dup", at = "2026-12-11T10:00:00Z", turnId = 2),
            PhoneSearchHit(id = "t5", kind = PhoneSearchHit.Kind.LIFE_TURN, title = "Kyoto hotel", snippet = "Booked", at = "2026-12-12T10:00:00Z", turnId = 5),
        )
        val merged = GlobalSearch.mergeTurns(held, remote)
        assertEquals(listOf(2, 5), merged.map { it.entry })
        assertEquals("09:00", merged.first().detail)
    }

    @Test fun remoteSearchDebouncesMergesFastThenDeepAndKeepsMatchingWhileTyping(): Unit = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val pauses = mutableListOf<Long>()
            val calls = mutableListOf<String>()
            val deepGate = CompletableDeferred<Unit>()
            val store = SearchStore(
                scope = scope,
                searchMessages = { q, _ ->
                    calls += "messages:$q"
                    ChatMessageSearchReply(
                        hits = listOf(
                            messageHit("m1", "Ben", "Dinner in Kyoto"),
                            messageHit("m2", "Sam", "Dinner in Osaka"),
                        ),
                    )
                },
                searchPhone = { q, tier, _ ->
                    calls += "phone:${tier.wire}:$q"
                    if (tier == PhoneSearchReply.Tier.DEEP) deepGate.await()
                    PhoneSearchReply(
                        tier = tier,
                        hits = if (tier == PhoneSearchReply.Tier.FAST) {
                            listOf(
                                PhoneSearchHit(id = "t1", kind = PhoneSearchHit.Kind.LIFE_TURN, title = "Dinner", snippet = "Kyoto spot", at = "2026-12-10T10:00:00Z", turnId = 7),
                                PhoneSearchHit(id = "screen-words:1", kind = PhoneSearchHit.Kind.SCREEN, title = "Safari · Dinner", snippet = "Kyoto ramen", at = "2026-12-10T10:00:00Z", appName = "Safari", screenRef = "screen-words:1"),
                            )
                        } else {
                            listOf(
                                PhoneSearchHit(id = "v1", kind = PhoneSearchHit.Kind.TRANSCRIPT, title = "Maya · Pendant", snippet = "Dinner in Kyoto", at = "2026-12-10T10:00:00Z", conversationId = "conv_1"),
                                PhoneSearchHit(id = "screen-words:1", kind = PhoneSearchHit.Kind.SCREEN, title = "Safari · Dinner", snippet = "dup", at = "2026-12-10T10:00:00Z", appName = "Safari", screenRef = "screen-words:1"),
                                PhoneSearchHit(id = "screen-words:2", kind = PhoneSearchHit.Kind.SCREEN, title = "Chrome · Izakaya", snippet = "Evening meal", at = "2026-12-10T09:00:00Z", appName = "Google Chrome", screenRef = "screen-words:2"),
                            )
                        },
                        notices = if (tier == PhoneSearchReply.Tier.DEEP) listOf("Indexing older recordings") else null,
                    )
                },
                pause = { pauses += it },
            )

            store.update("dinner", isOutOfReach = false)
            assertEquals(listOf(SearchStore.DEBOUNCE_MILLIS), pauses)
            assertEquals(2, store.messages.size)
            assertEquals(1, store.turns.size)
            assertEquals(listOf("screen-words:1"), store.screen.map { it.id })
            assertTrue(store.isSearching)
            assertFalse(store.hasFailed)

            deepGate.complete(Unit)
            assertEquals(1, store.transcripts.size)
            assertEquals(listOf("screen-words:1", "screen-words:2"), store.screen.map { it.id })
            assertEquals(listOf("Indexing older recordings"), store.notices)
            assertFalse(store.isSearching)

            // Narrowing query keeps still-matching hits immediately before next network reply lands.
            val nextGate = CompletableDeferred<Unit>()
            val store2 = SearchStore(
                scope = scope,
                searchMessages = { q, _ ->
                    if (q == "dinner kyoto") nextGate.await()
                    ChatMessageSearchReply(
                        hits = listOf(
                            messageHit("m1", "Ben", "Dinner in Kyoto"),
                            messageHit("m2", "Sam", "Dinner in Osaka"),
                        ),
                    )
                },
                searchPhone = { _, tier, _ -> PhoneSearchReply(tier = tier) },
                pause = {},
            )
            store2.update("dinner", isOutOfReach = false)
            assertEquals(2, store2.messages.size)
            store2.update("dinner kyoto", isOutOfReach = false)
            assertEquals(listOf("m1"), store2.messages.map { it.message.id })
            assertTrue(nextGate.complete(Unit))
        } finally {
            scope.cancel()
        }
    }

    @Test fun newerQueryCancelsStaleInFlightSearch() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val firstGate = CompletableDeferred<Unit>()
            val store = SearchStore(
                scope = scope,
                searchMessages = { q, _ ->
                    if (q == "first") firstGate.await()
                    ChatMessageSearchReply(hits = listOf(messageHit("m-$q", "Ben", "Hit for $q")))
                },
                searchPhone = { q, tier, _ ->
                    PhoneSearchReply(
                        tier = tier,
                        hits = listOf(PhoneSearchHit(id = "t-$q", kind = PhoneSearchHit.Kind.LIFE_TURN, title = q, snippet = q, at = "", turnId = 1)),
                    )
                },
                pause = {},
            )

            store.update("first", isOutOfReach = false)
            assertTrue(store.isSearching)

            store.update("second", isOutOfReach = false)
            assertEquals(listOf("m-second"), store.messages.map { it.message.id })
            assertFalse(store.isSearching)

            // Completing the stale first call must not overwrite "second".
            firstGate.complete(Unit)
            assertEquals(listOf("m-second"), store.messages.map { it.message.id })
        } finally {
            scope.cancel()
        }
    }

    @Test fun offlineAndErrorFallbackAndRetryRecovery() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var shouldFail = true
            var callCount = 0
            val store = SearchStore(
                scope = scope,
                searchMessages = { _, _ ->
                    callCount++
                    if (shouldFail) throw RuntimeException("computer unreachable")
                    ChatMessageSearchReply(hits = listOf(messageHit("m1", "Ben", "Kyoto")))
                },
                searchPhone = { _, tier, _ ->
                    callCount++
                    if (shouldFail) throw RuntimeException("computer unreachable")
                    PhoneSearchReply(tier = tier)
                },
                pause = {},
            )

            // Out of reach immediately fails without hitting the network.
            store.update("kyoto", isOutOfReach = true)
            assertTrue(store.hasFailed)
            assertFalse(store.isSearching)
            assertEquals(0, callCount)

            // Both fast calls failing marks hasFailed and clears computer hits.
            store.update("kyoto", isOutOfReach = false, isRetry = true)
            assertTrue(store.hasFailed)
            assertFalse(store.isSearching)
            assertTrue(store.messages.isEmpty())
            assertTrue(callCount > 0)

            // Retry once reachable recovers cleanly.
            shouldFail = false
            store.update("kyoto", isOutOfReach = false, isRetry = true)
            assertFalse(store.hasFailed)
            assertFalse(store.isSearching)
            assertEquals(listOf("m1"), store.messages.map { it.message.id })
        } finally {
            scope.cancel()
        }
    }

    @Test fun askLifeHandoffGuardsBlankAndOffline() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val asked = mutableListOf<String>()
            val store = SearchStore(
                scope = scope,
                searchMessages = { _, _ -> ChatMessageSearchReply() },
                searchPhone = { _, tier, _ -> PhoneSearchReply(tier = tier) },
                onAskLife = { asked += it },
            )

            assertFalse(store.askLife("   ", isOutOfReach = false))
            assertFalse(store.askLife("Where is my passport?", isOutOfReach = true))
            assertTrue(asked.isEmpty())

            assertTrue(store.askLife("  Where is my passport?  ", isOutOfReach = false))
            assertEquals(listOf("Where is my passport?"), asked)
        } finally {
            scope.cancel()
        }
    }

    @Test fun mergeScreenHitsDeduplicatesNearbyStintsAndKeepsDistinctOnes() {
        val fast = listOf(
            PhoneSearchHit(
                id = "screen-words:10", kind = PhoneSearchHit.Kind.SCREEN, title = "Energy Journal",
                snippet = "Cathode", at = "2026-12-10T10:02:00.000Z", appName = "Arc", screenRef = "screen-words:10",
            ),
        )
        val deep = listOf(
            PhoneSearchHit(
                id = "screen-words:10", kind = PhoneSearchHit.Kind.SCREEN, title = "Energy Journal",
                snippet = "dup id", at = "2026-12-10T10:02:00.000Z", appName = "Arc", screenRef = "screen-words:10",
            ),
            PhoneSearchHit(
                id = "screen-words:2026-12-10T10:00:00Z/2026-12-10T10:05:00Z/com.example.arc",
                kind = PhoneSearchHit.Kind.SCREEN, title = "Energy Journal",
                snippet = "nearby stint", at = "2026-12-10T10:05:00Z", appName = "Arc",
                screenRef = "screen-words:2026-12-10T10:00:00Z/2026-12-10T10:05:00Z/com.example.arc",
            ),
            PhoneSearchHit(
                id = "screen-words:40", kind = PhoneSearchHit.Kind.SCREEN, title = "Energy Journal",
                snippet = "later stint", at = "2026-12-10T12:05:00Z", appName = "Arc", screenRef = "screen-words:40",
            ),
            PhoneSearchHit(
                id = "screen-words:41", kind = PhoneSearchHit.Kind.SCREEN, title = "Energy Journal",
                snippet = "safari", at = "2026-12-10T10:03:00Z", appName = "Safari", screenRef = "screen-words:41",
            ),
        )
        val merged = GlobalSearch.mergeScreenHits(fast, deep)
        assertEquals(listOf("screen-words:10", "screen-words:40", "screen-words:41"), merged.map { it.id })
    }

    @Test fun partialTierFailureClearsStaleResultsWithoutLosingWorkingTiers() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var failFast = false
            var failDeep = false
            val store = SearchStore(
                scope = scope,
                searchMessages = { _, _ ->
                    ChatMessageSearchReply(hits = listOf(messageHit("m1", "Ben", "Dinner in Kyoto")))
                },
                searchPhone = { _, tier, _ ->
                    if (tier == PhoneSearchReply.Tier.FAST && failFast) throw RuntimeException("fast failed")
                    if (tier == PhoneSearchReply.Tier.DEEP && failDeep) throw RuntimeException("deep failed")
                    PhoneSearchReply(
                        tier = tier,
                        hits = if (tier == PhoneSearchReply.Tier.FAST) {
                            listOf(
                                PhoneSearchHit(id = "t1", kind = PhoneSearchHit.Kind.LIFE_TURN, title = "Dinner", snippet = "Kyoto", at = "2026-12-10T10:00:00Z", turnId = 7),
                                PhoneSearchHit(id = "screen-words:1", kind = PhoneSearchHit.Kind.SCREEN, title = "Dinner Kyoto", snippet = "Ramen", at = "2026-12-10T10:00:00Z", appName = "Arc", screenRef = "screen-words:1"),
                            )
                        } else {
                            listOf(
                                PhoneSearchHit(id = "v1", kind = PhoneSearchHit.Kind.TRANSCRIPT, title = "Dinner Kyoto", snippet = "Spoken", at = "2026-12-10T10:00:00Z", conversationId = "conv_1"),
                            )
                        },
                        notices = if (tier == PhoneSearchReply.Tier.DEEP) listOf("note") else null,
                    )
                },
                pause = {},
            )

            // Seed all tiers with a successful query.
            store.update("dinner", isOutOfReach = false)
            assertEquals(1, store.messages.size)
            assertEquals(1, store.turns.size)
            assertEquals(1, store.screen.size)
            assertEquals(1, store.transcripts.size)

            // Narrow query where deep fails: stale transcripts & notices must clear, current fast screen hits stay.
            failDeep = true
            store.update("dinner kyoto", isOutOfReach = false)
            assertFalse(store.hasFailed)
            assertEquals(1, store.screen.size)
            assertTrue(store.transcripts.isEmpty())
            assertTrue(store.notices.isEmpty())

            // Narrow again where fast fails (messages succeed) and deep fails: stale turns & screen must clear.
            failFast = true
            store.update("dinner kyoto", isOutOfReach = false, isRetry = true)
            assertFalse(store.hasFailed)
            assertEquals(1, store.messages.size)
            assertTrue(store.turns.isEmpty())
            assertTrue(store.screen.isEmpty())
            assertTrue(store.transcripts.isEmpty())
        } finally {
            scope.cancel()
        }
    }

    private fun chatRow(ref: String, name: String, preview: String) = ChatRow(
        ref = ref,
        source = "whatsapp",
        name = name,
        last = ChatRow.Last(id = "msg:1", at = Instant.parse("2026-12-10T10:00:00Z"), preview = preview),
    )

    private fun messageHit(id: String, name: String, snippet: String) = ChatMessageSearchReply.Hit(
        chat = ChatMessageSearchReply.ChatHead(ref = "chat:whatsapp|1", source = "whatsapp", name = name),
        message = ChatMessageSearchReply.HitMessage(id = id, at = "2026-12-10T10:00:00Z", snippet = snippet),
    )
}
