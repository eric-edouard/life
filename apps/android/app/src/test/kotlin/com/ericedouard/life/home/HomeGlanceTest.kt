package com.ericedouard.life.home

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionProof
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.thread.ThreadPage
import com.ericedouard.life.settings.agents.AgentWork
import com.ericedouard.life.shell.LinkAction
import java.nio.file.Files
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val NOW = 1_800_000_000_000L
private const val MINUTE = 60_000L
private const val HOUR = 60 * MINUTE

class HomeGlanceTest {
    private val clock = HisClock(ZoneOffset.UTC, is24Hour = true)

    private fun card(
        ref: String,
        title: String = "Title $ref",
        deadline: Long? = null,
        draft: Draft? = null,
        revision: RequestForOwner.Revision? = null,
        wroteSince: RequestForOwner.WroteSince? = null,
        isWaiting: Boolean = true,
    ) = RequestThreadItem(
        ref = ref,
        state = RequestThreadItem.State.NEEDS_YOU,
        isOpen = true,
        card = RequestForOwner(
            ref = ref,
            cardVersion = "v1",
            group = RequestForOwnerGroup.YOUR_MOVE,
            isWaitingOnOwner = isWaiting,
            title = title,
            question = "Question",
            asker = "Life",
            deadline = deadline?.let(Instant::ofEpochMilli),
            draft = draft,
            options = emptyList(),
            clips = emptyList(),
            likelyPeople = emptyList(),
            links = emptyList(),
            revision = revision,
            wroteSince = wroteSince,
        ),
    )

    @Test fun onlineMeetingLocationsAreNotPlaces() {
        assertTrue(HomeGlance.isLink("Google Meet"))
        assertTrue(HomeGlance.isLink("zoom meeting"))
        assertTrue(HomeGlance.isLink("https://meet.example.com/abc"))
        assertTrue(HomeGlance.isLink("meet.example.com/abc"))
        assertFalse(HomeGlance.isLink("12 Example Street"))

        val online = HomeGlance.eventOf(NextCalendarEvent.Event("Standup", Instant.ofEpochMilli(NOW + 10 * MINUTE), "Google Meet"))
        assertNull(online?.place)

        val physical = HomeGlance.eventOf(NextCalendarEvent.Event("Dentist", Instant.ofEpochMilli(NOW + 10 * MINUTE), "12 Example Street"))
        assertEquals("12 Example Street", physical?.place)
    }

    @Test fun eventWithPlaceLeadsWithinOneHour() {
        val near = HomeGlance.Event("Dentist", NOW + 14 * MINUTE, "12 Example Street")
        val online = HomeGlance.Event("Call", NOW + 14 * MINUTE, null)
        val far = HomeGlance.Event("Dinner", NOW + 2 * HOUR, "Cafe")
        val card = HomeGlance.Card("dec_1", "Reply to Mai")

        val leading = HomeGlance("p1", cards = HomeGlance.Cards(NOW, 1, listOf(card)), nextEvent = HomeGlance.NextEvent(NOW, near))
        assertEquals(HomeGlance.Lead.OfEvent(near), leading.shown(NOW).lead)
        assertEquals(listOf(card), leading.shown(NOW).cards)
        assertEquals(1, leading.shown(NOW).waiting)

        val notOnline = leading.copy(nextEvent = HomeGlance.NextEvent(NOW, online))
        assertEquals(HomeGlance.Lead.OfCard(card), notOnline.shown(NOW).lead)
        assertEquals(online, notOnline.shown(NOW).event)

        val notFar = leading.copy(nextEvent = HomeGlance.NextEvent(NOW, far))
        assertEquals(HomeGlance.Lead.OfCard(card), notFar.shown(NOW).lead)
        assertEquals(far, notFar.shown(NOW).event)
    }

    @Test fun draftsRespectRedoingAndWroteSinceAndClipping() {
        val longText = "a".repeat(250)
        val page = ThreadPage(
            entries = emptyList(),
            cards = listOf(
                card("c1", draft = Draft(to = "Mai", text = longText)),
                card("c2", draft = Draft(to = "Leo", text = "Old"), revision = RequestForOwner.Revision("2026-12-24T00:00:00Z", "shorter", RequestForOwner.Revision.State.REDOING)),
                card("c3", draft = Draft(to = "Noa", text = "Old"), wroteSince = RequestForOwner.WroteSince("2026-12-24T00:00:00Z")),
                card("c4", isWaiting = false),
            ),
        )
        val cards = HomeGlance.cardsOf(page, NOW, "https://life.example", "client-1")
        assertEquals(3, cards.count)
        assertEquals(HomeGlance.DRAFT_KEPT, cards.first[0].draft?.length)
        assertTrue(cards.first[0].hasDraft)
        assertFalse(cards.first[1].hasDraft)
        assertNull(cards.first[1].draft)
        assertFalse(cards.first[2].hasDraft)
        assertNull(cards.first[2].draft)
    }

    @Test fun waitingSortsSoonestDeadlineFirstAndDropsGone() {
        val page = ThreadPage(
            entries = emptyList(),
            cards = listOf(
                card("late", deadline = NOW + 5 * HOUR),
                card("none"),
                card("soon", deadline = NOW + HOUR),
                card("gone", deadline = NOW + MINUTE),
            ),
        )
        val cards = HomeGlance.cardsOf(page, NOW, null, null) { it.ref == "gone" }
        assertEquals(listOf("soon", "late", "none"), cards.first.map { it.ref })
        assertEquals(3, cards.count)
    }

    @Test fun partsAgeAndWorkIsNeverShownStale() {
        val c = HomeGlance.Card("dec_1", "Saturday?")
        val glance = HomeGlance(
            pairingId = "p1",
            cards = HomeGlance.Cards(NOW, 1, listOf(c)),
            work = HomeGlance.Work(NOW, listOf("Booking plumber")),
        )

        val fresh = glance.shown(NOW + 30 * MINUTE)
        assertNull(fresh.asOf)
        assertEquals(listOf("Booking plumber"), fresh.work)

        val stale = glance.shown(NOW + 61 * MINUTE)
        assertEquals(NOW, stale.asOf)
        assertTrue(stale.work.isEmpty())

        val dropped = glance.shown(NOW + 12 * HOUR)
        assertEquals(HomeGlance.Lead.CatchUp, dropped.lead)
        assertTrue(dropped.work.isEmpty())
    }

    @Test fun storeIsolatesPairingsAndClearsOnUnpair() {
        val dir = Files.createTempDirectory("home-glance-test").toFile()
        try {
            var activePairing: String? = "p1"
            val store = HomeGlanceStore(dir) { activePairing }
            val saved = store.update("p1", "https://life.example", "c1") {
                it.copy(cards = HomeGlance.Cards(NOW, 1, listOf(HomeGlance.Card("dec_1", "Owner words"))))
            }
            assertTrue(saved)
            assertNotNull(store.load("p1"))
            assertNull("another pairing must never see p1's copy", store.load("p2"))
            assertNull("unpaired must never see any copy", store.load(null))

            activePairing = null
            store.clear()
            assertNull("unpairing leaves nothing on disk", store.load("p1"))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun delayedPublicationAcrossUnpairOrReplaceIsIgnored() {
        val dir = Files.createTempDirectory("home-glance-race-test").toFile()
        try {
            var activePairing: String? = "p1"
            val store = HomeGlanceStore(dir) { activePairing }
            assertTrue(store.update("p1", "https://life-1.example", "c1") {
                it.copy(work = HomeGlance.Work(NOW, listOf("Old task")))
            })

            // Unpair while an old p1 write is in flight.
            activePairing = null
            store.clear()
            assertFalse(store.update("p1", "https://life-1.example", "c1") {
                it.copy(work = HomeGlance.Work(NOW + MINUTE, listOf("Stale p1 task")))
            })
            assertNull(store.load("p1"))

            // Replace pairing with p2 while a delayed p1 write arrives.
            activePairing = "p2"
            assertFalse(store.update("p1", "https://life-1.example", "c1") {
                it.copy(cards = HomeGlance.Cards(NOW + MINUTE, 1, listOf(HomeGlance.Card("dec_old", "Leak"))))
            })
            assertNull(store.load("p1"))
            assertNull(store.load("p2"))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun locallyHandledCardsAreExcludedWhileKeepingReadAt() {
        val cDiscarded = card("discarded")
        val cQueued = card("queued")
        val cSucceeded = card("succeeded")
        val cLeavesOpen = card("leavesOpen")
        val cLater = card("later")
        val cFailed = card("failed")
        val cOpen = card("open")
        val page = ThreadPage(entries = emptyList(), cards = listOf(cDiscarded, cQueued, cSucceeded, cLeavesOpen, cLater, cFailed, cOpen))
        val states = mapOf<String, ActionState>(
            "succeeded" to ActionState.Succeeded(ActionProof.Answered(AnswerResult("succeeded", "answer"))),
            "leavesOpen" to ActionState.Succeeded(
                ActionProof.Answered(
                    AnswerResult(
                        "leavesOpen",
                        "answer",
                        doneSeen = RequestForOwner.DoneSeen(RequestForOwner.DoneSeen.State.MAYBE),
                    ),
                ),
            ),
            "later" to ActionState.Succeeded(
                ActionProof.Answered(AnswerResult("later", "answer", changed = AnswerResult.Changed(answer = "later"))),
            ),
            "failed" to ActionState.Failed(ActionFailure.of(CallError.Unreachable)),
        )
        val originalReadAt = NOW - 20 * MINUTE
        val cards = HomeGlance.cardsOf(page, originalReadAt, null, null) { ask ->
            HomeGlance.isLocallyHandled(
                ask = ask,
                isDiscarded = ask.ref == "discarded",
                queuedRefs = setOf("queued"),
                states = states,
            )
        }
        assertEquals(originalReadAt, cards.readAt)
        assertEquals(listOf("leavesOpen", "failed", "open"), cards.first.map { it.ref })
        assertEquals(3, cards.count)
    }

    @Test fun cardLinkMatchesLinkActionParserAndOnlyNavigates() {
        val link = HomeGlance.cardLink("requestForOwner:dec_1", "https://life.example", "phone-1")
        val action = LinkAction.of(link)
        assertEquals(LinkAction.Open("requestForOwner:dec_1", "https://life.example", "phone-1"), action)
    }

    @Test fun sameContentWithinFiveMinutesIsSkipped() {
        val cards = HomeGlance.Cards(NOW, 0, emptyList())
        val first = HomeGlance("p1", cards = cards)
        val sameSoon = HomeGlance("p1", cards = cards.copy(readAt = NOW + 2 * MINUTE))
        val sameLater = HomeGlance("p1", cards = cards.copy(readAt = NOW + 6 * MINUTE))
        assertFalse(sameSoon.isWorthKeeping(first))
        assertTrue(sameLater.isWorthKeeping(first))
    }

    @Test fun sizesAndWordsMatchRulesWithoutDashes() {
        assertEquals(HomeWidgetSize.Small, HomeWidgetSize.of(110, 110))
        assertEquals(HomeWidgetSize.Medium, HomeWidgetSize.of(250, 110))
        assertEquals(HomeWidgetSize.Large, HomeWidgetSize.of(250, 220))
        assertEquals("14 min", HomeWords.minutesUntil(NOW + 14 * MINUTE, NOW))
        assertEquals("1 min", HomeWords.minutesUntil(NOW + 20_000L, NOW))
        assertEquals("Now", HomeWords.minutesUntil(NOW, NOW))
        assertEquals("As of 14:10", HomeWords.age(Instant.parse("2026-12-24T14:10:00Z").toEpochMilli(), clock))
        assertEquals(
            "At 14:20, 12 Example Street",
            HomeWords.at(HomeGlance.Event("Dentist", Instant.parse("2026-12-24T14:20:00Z").toEpochMilli(), "12 Example Street"), clock),
        )
        val copy = listOf(
            HomeWords.OPEN_LIFE, HomeWords.ASK_LIFE, HomeWords.OPEN, HomeWords.OPEN_DRAFT,
            HomeWords.DRAFT_READY, HomeWords.WORKING, HomeWords.CATCH_UP,
            HomeWords.NOTHING_WAITING_SHORT, HomeWords.NOTHING_WAITING,
        )
        assertTrue(copy.none { "—" in it || "–" in it })
    }

    @Test fun nextCalendarEventDecodesWireJson() {
        val text = """{"event":{"title":"Dentist","startsAt":"2026-12-24T14:20:00.000Z","location":"12 Example Street"}}"""
        val decoded = LifeAPI.json.decodeFromString<NextCalendarEvent>(text)
        assertEquals("Dentist", decoded.event?.title)
        assertEquals("12 Example Street", decoded.event?.location)

        val none = LifeAPI.json.decodeFromString<NextCalendarEvent>("""{"event":null}""")
        assertNull(none.event)
    }

    @Test fun agentWorkUsesDoingOrMatter() {
        val work = HomeGlance.workOf(
            AgentWork(running = listOf(AgentWork.Turn(matter = "Tax", doing = "Checking receipts"), AgentWork.Turn(matter = "Trip", doing = " "))),
            NOW,
        )
        assertEquals(listOf("Checking receipts", "Trip"), work.doing)
    }

    @Test fun serializedWidgetRenderNeverOverwritesUnpairClearWithStaleSnapshot() {
        val published = mutableListOf<String?>()
        val firstEntered = java.util.concurrent.CountDownLatch(1)
        val releaseFirst = java.util.concurrent.CountDownLatch(1)
        var current: HomeGlance? = HomeGlance(
            pairingId = "pair-1",
            work = HomeGlance.Work(readAt = NOW, doing = listOf("Checking receipts")),
        )

        val slowRender = Thread {
            HomeWidget.renderSerialized(
                load = { current },
                publish = { glance ->
                    firstEntered.countDown()
                    releaseFirst.await(5, java.util.concurrent.TimeUnit.SECONDS)
                    published += glance?.work?.doing?.firstOrNull()
                },
            )
        }
        slowRender.start()
        assertTrue(firstEntered.await(5, java.util.concurrent.TimeUnit.SECONDS))

        // Unpair clears current snapshot and triggers unpair refresh while slowRender is still inside publish.
        current = null
        val unpairRefresh = Thread {
            HomeWidget.renderSerialized(load = { current }, publish = { glance -> published += glance?.work?.doing?.firstOrNull() })
        }
        unpairRefresh.start()
        releaseFirst.countDown()
        slowRender.join(5_000)
        unpairRefresh.join(5_000)

        // Unpair refresh must ALWAYS win as the final published state (null), never overwritten by stale words.
        assertEquals(listOf("Checking receipts", null), published)
    }

    @Test fun serializedCardPublisherNeverOverwritesSettledStateWithEarlierRead() = runBlocking {
        val dir = Files.createTempDirectory("home-glance-order").toFile()
        try {
            val store = HomeGlanceStore(dir) { "pair-1" }
            val page = ThreadPage(entries = emptyList(), cards = listOf(card("req_1", title = "Reply to Pat")))
            val threadRead = MutableStateFlow<Triple<String, ThreadPage, Long>?>(null)
            val gone = MutableStateFlow<Map<String, String>>(emptyMap())
            val queued = MutableStateFlow<Set<String>>(emptySet())
            val states = MutableStateFlow<Map<String, ActionState>>(emptyMap())

            val firstEntered = CompletableDeferred<Unit>()
            val releaseFirst = CompletableDeferred<Unit>()
            val settledDone = CompletableDeferred<Unit>()
            var publications = 0

            val job = launch {
                combine(threadRead, gone, queued, states) { read, g, q, s ->
                    read?.let { (pairingId, p, readAt) ->
                        val cards = HomeGlance.cardsOf(p, readAt, "https://life.example", "client-1") { ask ->
                            HomeGlance.isLocallyHandled(
                                ask = ask,
                                isDiscarded = g[ask.ref] == ask.card?.cardVersion,
                                queuedRefs = q,
                                states = s,
                            )
                        }
                        cards to pairingId
                    }
                }.collect { pair ->
                    val (cards, pairingId) = pair ?: return@collect
                    publications++
                    if (publications == 1) {
                        firstEntered.complete(Unit)
                        releaseFirst.await()
                    }
                    store.update(pairingId, "https://life.example", "client-1") { it.copy(cards = cards) }
                    if (cards.count == 0) settledDone.complete(Unit)
                }
            }

            // Emit an open-card read first, then settle the card locally while the first publication is in flight.
            threadRead.value = Triple("pair-1", page, NOW)
            firstEntered.await()
            gone.value = mapOf("req_1" to "v1")
            releaseFirst.complete(Unit)
            settledDone.await()
            job.cancel()

            val stored = store.load("pair-1")
            assertNotNull(stored)
            assertEquals(0, stored?.cards?.count)
            assertTrue(stored?.cards?.first.orEmpty().isEmpty())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun faceOfAndAvatarResolutionHandlePartyPhotoInitialAndOrg() {
        val person = Party(
            ref = "person:mai",
            name = "Mai Sample",
            kind = Party.Kind.PERSON,
            picture = Party.Picture("pic_mai"),
        )
        val org = Party(
            ref = "org:northwind",
            name = "Northwind Studio",
            kind = Party.Kind.ORGANIZATION,
        )
        val personCard = card("c_person", draft = Draft(channel = "whatsapp", to = "Mai Sample", text = "Hi")).card!!.copy(
            likelyPeople = listOf(person),
        )
        val personFace = HomeGlance.faceOf(personCard)
        assertEquals("Mai Sample", personFace.name)
        assertFalse(personFace.isOrganization)
        assertEquals("pic_mai", personFace.pictureId)
        assertEquals("whatsapp", personFace.network)

        assertEquals(
            HomeWidgetAvatar.Spec.LocalPicture("pic_mai", isOrganization = false),
            HomeWidgetAvatar.resolve(personFace) { it == "pic_mai" },
        )
        assertEquals(
            HomeWidgetAvatar.Spec.Initial("M", HomeWidgetAvatar.hueIndex("Mai Sample"), isOrganization = false),
            HomeWidgetAvatar.resolve(personFace) { false },
        )

        val orgCard = card("c_org").card!!.copy(likelyPeople = listOf(org))
        val orgFace = HomeGlance.faceOf(orgCard)
        assertTrue(orgFace.isOrganization)
        assertEquals(
            HomeWidgetAvatar.Spec.Initial("N", HomeWidgetAvatar.hueIndex("Northwind Studio"), isOrganization = true),
            HomeWidgetAvatar.resolve(orgFace) { false },
        )

        // Bare phone number has no initial letter -> Spec.None.
        assertEquals(HomeWidgetAvatar.Spec.None, HomeWidgetAvatar.resolve(HomeGlance.Card.Face(name = "+1 555 010 9999")) { false })
    }

    @Test fun pictureCacheRejectsTraversalAndClearsOnUnpair() {
        val dir = Files.createTempDirectory("home-glance-pic").toFile()
        try {
            var activePairing: String? = "pair-1"
            val store = HomeGlanceStore(dir) { activePairing }
            assertNull(store.pictureFile("../escape"))
            assertNull(store.pictureFile("a/b"))
            assertNull(store.pictureFile(""))
            assertTrue(store.savePicture("pair-1", "pic_1", byteArrayOf(1, 2, 3)))
            assertTrue(store.pictureFile("pic_1")?.isFile == true)
            assertFalse(store.savePicture("other-pair", "pic_2", byteArrayOf(4, 5)))
            store.clear()
            assertFalse(store.pictureFile("pic_1")?.exists() == true)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun eventUrisRouteToDirectionsOrCalendarCleanly() {
        val physical = HomeGlance.Event("Dentist", NOW + 15 * MINUTE, "12 Example Street")
        val online = HomeGlance.Event("Standup", NOW + 15 * MINUTE, null)

        assertEquals("content://com.android.calendar/time/${physical.startsAt}", HomeWords.eventUri(physical, forDirections = false))
        assertEquals("geo:0,0?q=12+Example+Street", HomeWords.eventUri(physical, forDirections = true))
        assertEquals("content://com.android.calendar/time/${online.startsAt}", HomeWords.eventUri(online, forDirections = true))
    }
}
