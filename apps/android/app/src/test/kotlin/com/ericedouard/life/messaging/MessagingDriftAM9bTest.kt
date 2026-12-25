package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.ChatAnswer
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.files.AttachmentPager
import java.time.Instant
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM unit tests for A-M9b (#5352 PageDraftReveal, #5418 pagination runaway guard, #5489 draftActivity, #5409 pager). */
class MessagingDriftAM9bTest {
    // #5352 PageDraftReveal

    @Test fun pageDraftRevealRevealsOnceCancelsOnUserScrollAndSuppressesPillDuringJump() {
        val geometry = PageDraftReveal.Geometry(
            offsetY = 0.0,
            contentHeight = 1400.0,
            containerHeight = 600.0,
            draftMinY = 900.0,
            draftMaxY = 1120.0,
        )
        // Normal draft seats bottom + margin inside viewport: 1120 + 16 - 600 = 536.
        assertEquals(536.0, PageDraftReveal.targetOffset(geometry)!!, 0.01)

        // Multi-screen draft aligns its top + margin so the owner starts at the beginning.
        val tall = geometry.copy(draftMinY = 700.0, draftMaxY = 1600.0, contentHeight = 1800.0)
        assertEquals(684.0, PageDraftReveal.targetOffset(tall)!!, 0.01)

        // Invalid geometry returns null safely.
        assertNull(PageDraftReveal.targetOffset(geometry.copy(containerHeight = 0.0)))
        assertNull(PageDraftReveal.targetOffset(geometry.copy(draftMaxY = geometry.draftMinY)))

        // Arrival triggers one-shot reveal; identical in-flight target does not re-fire.
        val initial = PageDraftReveal(revealsDraft = true)
        val (animating, firstTarget) = initial.revealTarget(
            hasWaitingDraft = true,
            isTopLayer = true,
            isRestoringRotation = false,
            isUserScrolling = false,
            geometry = geometry,
        )
        assertEquals(536.0, firstTarget!!, 0.01)
        assertTrue(animating.isAnimatingReveal)
        assertFalse(PageDraftReveal.showsDraftPill(true, isRestoringRotation = false, isAnimatingReveal = animating.isAnimatingReveal, geometry = geometry))
        val (_, repeatTarget) = animating.revealTarget(
            hasWaitingDraft = true,
            isTopLayer = true,
            isRestoringRotation = false,
            isUserScrolling = false,
            geometry = geometry,
        )
        assertNull(repeatTarget)

        // Manual scroll cancels auto-reveal permanently.
        val cancelled = initial.revealTarget(
            hasWaitingDraft = true,
            isTopLayer = true,
            isRestoringRotation = false,
            isUserScrolling = true,
            geometry = geometry,
        ).first
        assertFalse(cancelled.isPending)
        assertFalse(cancelled.isAnimatingReveal)
        assertNull(
            cancelled.revealTarget(
                hasWaitingDraft = true,
                isTopLayer = true,
                isRestoringRotation = false,
                isUserScrolling = false,
                geometry = geometry,
            ).second,
        )

        // Pill floats once scroll is idle and draft is still below viewport.
        assertTrue(PageDraftReveal.showsDraftPill(true, isRestoringRotation = false, isAnimatingReveal = false, geometry = geometry))
        assertFalse(PageDraftReveal.showsDraftPill(false, isRestoringRotation = false, isAnimatingReveal = false, geometry = geometry))
        assertFalse(PageDraftReveal.showsDraftPill(true, isRestoringRotation = true, isAnimatingReveal = false, geometry = geometry))
    }

    @Test fun pageDraftRevealWaitingOutgoingPredicateGuardsAllClosedAndBusyStates() {
        assertTrue(
            PageDraftReveal.isWaitingOutgoingDraft(
                hasDraft = true,
                hasOutgoingOption = true,
                isAnswerable = true,
                isClosed = false,
                isSent = false,
                isQueued = false,
                isDiscarded = false,
                isAnswering = false,
                isEditing = false,
            ),
        )
        assertFalse(PageDraftReveal.isWaitingOutgoingDraft(false, true, true, false, false, false, false, false, false))
        assertFalse(PageDraftReveal.isWaitingOutgoingDraft(true, false, true, false, false, false, false, false, false))
        assertFalse(PageDraftReveal.isWaitingOutgoingDraft(true, true, true, true, false, false, false, false, false))
        assertFalse(PageDraftReveal.isWaitingOutgoingDraft(true, true, true, false, true, false, false, false, false))
        assertFalse(PageDraftReveal.isWaitingOutgoingDraft(true, true, true, false, false, true, false, false, false))
        assertFalse(PageDraftReveal.isWaitingOutgoingDraft(true, true, true, false, false, false, true, false, false))
        assertFalse(PageDraftReveal.isWaitingOutgoingDraft(true, true, true, false, false, false, false, true, false))
        assertFalse(PageDraftReveal.isWaitingOutgoingDraft(true, true, true, false, false, false, false, false, true))
    }

    // #5418 Upward pagination runaway guard

    @Test fun paginationNextCursorStopsRepeatingCyclicEmptyAndBlankCursors() {
        assertEquals("c2", paginationNextCursor("c1", "c2", addedCount = 5, seenCursors = emptySet()))
        assertNull("Same cursor stops loop", paginationNextCursor("c1", "c1", addedCount = 5, seenCursors = emptySet()))
        assertNull("Seen cursor stops cycle", paginationNextCursor("c2", "c1", addedCount = 5, seenCursors = setOf("c1")))
        assertNull("Zero new messages stops runaway", paginationNextCursor("c1", "c2", addedCount = 0, seenCursors = emptySet()))
        assertNull("Blank cursor stops", paginationNextCursor("c1", "  ", addedCount = 5, seenCursors = emptySet()))
        assertNull("Null cursor stops", paginationNextCursor("c1", null, addedCount = 5, seenCursors = emptySet()))
    }

    @Test fun chatPageModelStopsUpwardPaginationOnStuckAndCyclicCursors() = runBlocking {
        FakeLife().use { life ->
            val store = FakeLife.Memory(life.pair())
            val client = MCPClient(store)
            val model = ChatPageModel({ store.held?.let { LifeAPI(client, it.pairingId) } }, ChatTarget(chat = "chat:whatsapp|birch-room"))
            var step = 0
            life.answer = {
                step++
                when (step) {
                    // Initial page returns msg 2 with earlier = c1.
                    1 -> pageJson(listOf("m2" to "2026-12-25T10:02:00Z"), earlier = "c1")
                    // First earlier page returns msg 1 with a stuck repeating cursor c1.
                    2 -> pageJson(listOf("m1" to "2026-12-25T10:01:00Z"), earlier = "c1")
                    else -> pageJson(listOf("m0" to "2026-12-25T10:00:00Z"), earlier = "c1")
                }
            }
            model.open()
            assertTrue(model.hasEarlier)
            model.readEarlier()
            assertEquals(2, model.messages.size)
            assertFalse("Stuck cursor clears hasEarlier", model.hasEarlier)
            val requestsAfterStuck = life.bodies.size
            model.readEarlier()
            assertEquals("No runaway request after stuck cursor", requestsAfterStuck, life.bodies.size)

            // Cyclic cursor (c1 -> c2 -> c1) also terminates cleanly.
            model.close()
            step = 0
            life.answer = {
                step++
                when (step) {
                    1 -> pageJson(listOf("m3" to "2026-12-25T10:03:00Z"), earlier = "c1")
                    2 -> pageJson(listOf("m2" to "2026-12-25T10:02:00Z"), earlier = "c2")
                    else -> pageJson(listOf("m1" to "2026-12-25T10:01:00Z"), earlier = "c1")
                }
            }
            model.open()
            model.readEarlier()
            assertTrue(model.hasEarlier)
            model.readEarlier()
            assertFalse("Cyclic cursor terminates pagination", model.hasEarlier)
            val requestsAfterCycle = life.bodies.size
            model.readEarlier()
            assertEquals(requestsAfterCycle, life.bodies.size)
        }
    }

    // #5489 ChatSends.draftActivity

    @Test fun draftActivityTracksWroteSinceRevisionStopAndReplacementChain() {
        val door = object : ChatSendDoor {
            override suspend fun askAndSend(
                card: OwnerComposedMessage,
                isReachable: () -> Boolean,
                sameSecond: () -> List<String>,
                asked: (ref: String, cardVersion: String) -> Unit,
            ) = ChatAnswerEnd.OutOfReach

            override suspend fun answerCard(ref: String, cardVersion: String, isReachable: () -> Boolean) = ChatAnswerEnd.OutOfReach

            override suspend fun answerDraft(answer: ChatAnswer, isReachable: () -> Boolean) =
                ChatAnswerEnd.Answered("draft:orig", ActionState.Idle)
        }
        val sends = ChatSends(door)
        val base = ChatPageDraft(
            requestForOwner = "draft:new",
            cardVersion = "v1",
            draft = Draft(to = "Cedar", channel = "whatsapp", text = "See you soon"),
        )
        assertFalse(sends.draftActivity(base).isBusy)

        val wroteSince = base.copy(wroteSince = RequestForOwner.WroteSince("2026-12-25T10:00:00Z"))
        assertTrue(sends.draftActivity(wroteSince).isRedrafting)
        assertTrue(sends.draftActivity(wroteSince).isBusy)

        // Stop suppresses redrafting for that exact cardVersion.
        sends.stopChange(wroteSince.requestForOwner, wroteSince.cardVersion)
        assertFalse(sends.draftActivity(wroteSince).isRedrafting)
        assertFalse(sends.draftActivity(wroteSince).isBusy)
        // New cardVersion is not suppressed by the old version's Stop.
        assertTrue(sends.draftActivity(wroteSince.copy(cardVersion = "v2")).isRedrafting)

        // fallbackSentChange marks redrafting when revision is active.
        assertTrue(sends.draftActivity(base, fallbackSentChange = "Make it shorter").isRedrafting)

        // RequestForOwner overload shares the same logic and ignores NOT_CHANGED revision.
        val cardNotChanged = RequestForOwner(
            ref = "draft:card",
            cardVersion = "v1",
            group = RequestForOwnerGroup.YOUR_MOVE,
            title = "Reply to Maple",
            question = "Send?",
            asker = "life",
            options = emptyList(),
            clips = emptyList(),
            likelyPeople = emptyList(),
            links = emptyList(),
            revision = RequestForOwner.Revision("2026-12-25T10:00:00Z", "shorter", RequestForOwner.Revision.State.NOT_CHANGED),
        )
        assertFalse(sends.draftActivity(cardNotChanged).isBusy)
        val cardRedoing = cardNotChanged.copy(
            revision = RequestForOwner.Revision("2026-12-25T10:01:00Z", "shorter", RequestForOwner.Revision.State.REDOING),
        )
        assertTrue(sends.draftActivity(cardRedoing).isRedrafting)
    }

    // #5409 Paged chat attachments

    @Test fun attachmentPagerAndChatPhotoItemsFilterHiddenDeletedMissingAndDedupe() {
        val single = AttachmentPager(count = 1, initialIndex = 3)
        assertFalse(single.isPaged)
        assertEquals(0, single.currentIndex)
        assertNull(single.positionLabel)

        val paged = AttachmentPager(count = 3, initialIndex = 1)
        assertTrue(paged.isPaged)
        assertTrue(paged.canGoPrevious)
        assertTrue(paged.canGoNext)
        assertEquals("2 of 3", paged.positionLabel)
        assertEquals("3 of 3", paged.step(1).positionLabel)
        assertFalse(paged.step(5).canGoNext)
        assertFalse(paged.step(-5).canGoPrevious)

        val at = Instant.parse("2026-12-25T09:00:00Z")
        fun msg(id: String, offsetSec: Long, files: List<ChatMessage.File>, hidden: Boolean = false, deleted: ChatMessage.Deleted? = null) =
            MessageRow(
                message = ChatMessage(
                    id = id,
                    chat = "chat:whatsapp|birch",
                    at = at.plusSeconds(offsetSec),
                    fromMe = false,
                    hidden = hidden,
                    deleted = deleted,
                    files = files,
                ),
                newDay = null,
                opensRun = true,
                closesRun = true,
                newNetwork = null,
                isFirstUnread = false,
            )

        // Newest-first list as held by ChatPageScreen.
        val rowsNewestFirst = listOf(
            msg("m4", 4, listOf(ChatMessage.File(kind = "photo", name = "latest.jpg", token = "t-2", mime = "image/jpeg"))),
            msg("m3", 3, listOf(ChatMessage.File(kind = "photo", name = "dup.jpg", token = "t-1", mime = "image/jpeg"))),
            msg("m2", 2, listOf(ChatMessage.File(kind = "photo", name = "hidden.jpg", token = "t-hid", mime = "image/jpeg")), hidden = true),
            msg("m1", 1, listOf(ChatMessage.File(kind = "photo", name = "gone.jpg", token = "t-del", mime = "image/jpeg")), deleted = ChatMessage.Deleted(at)),
            msg("m0", 0, listOf(
                ChatMessage.File(kind = "photo", name = "first.jpg", token = "t-1", mime = "image/jpeg"),
                ChatMessage.File(kind = "photo", name = "missing.jpg", token = "t-miss", mime = "image/jpeg", present = false),
                ChatMessage.File(kind = "video", name = "clip.mp4", token = "t-vid", mime = "video/mp4"),
            )),
        )
        val items = chatPhotoItems(rowsNewestFirst, openFor = { null }, tappedToken = "t-2", tappedPreview = null)
        assertEquals(listOf("t-1", "t-2"), items.map { it.token })
        assertNotNull(items.firstOrNull { it.token == "t-2" })
    }

    private fun pageJson(messages: List<Pair<String, String>>, earlier: String?): String {
        val chat = JsonObject(mapOf("ref" to JsonPrimitive("chat:whatsapp|birch-room"), "name" to JsonPrimitive("Birch")))
        val msgArray = JsonArray(
            messages.map { (id, iso) ->
                JsonObject(
                    mapOf(
                        "id" to JsonPrimitive(id),
                        "chat" to JsonPrimitive("chat:whatsapp|birch-room"),
                        "at" to JsonPrimitive(iso),
                        "fromMe" to JsonPrimitive(false),
                        "text" to JsonPrimitive("Hi $id"),
                    ),
                )
            },
        )
        val fields = mutableMapOf<String, kotlinx.serialization.json.JsonElement>(
            "chat" to chat,
            "messages" to msgArray,
            "isStart" to JsonPrimitive(earlier == null),
        )
        earlier?.let { fields["earlier"] = JsonPrimitive(it) }
        return Json.encodeToString(JsonObject.serializer(), JsonObject(fields))
    }
}
