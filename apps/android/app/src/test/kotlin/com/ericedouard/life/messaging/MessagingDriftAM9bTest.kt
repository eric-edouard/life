package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.ChatAnswer
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.RequestForOwner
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

    @Test fun pageDraftRevealStartsPendingCancelsOnUserScrollAndClearsAnimatingOnIdle() {
        val initial = PageDraftReveal(isPending = true)
        assertTrue(initial.isPending)
        assertFalse(initial.isAnimatingReveal)

        // Programmatic reveal suppresses pill flash until scroll settles.
        val jumping = initial.notePillJump()
        assertFalse(jumping.isPending)
        assertTrue(jumping.isAnimatingReveal)
        val idleAfterJump = jumping.noteScrollIdle()
        assertFalse(idleAfterJump.isPending)
        assertFalse(idleAfterJump.isAnimatingReveal)

        // Manual scroll cancels auto-reveal permanently.
        val cancelled = initial.noteUserScroll()
        assertFalse(cancelled.isPending)
        assertFalse(cancelled.isAnimatingReveal)
    }

    // #5418 Upward and downward pagination runaway guard

    @Test fun paginationNextCursorStopsRepeatingCyclicEmptyAndBlankCursors() {
        assertEquals("c2", paginationNextCursor("c1", "c2", addedCount = 5, seenCursors = emptySet()))
        assertNull("Same cursor stops loop", paginationNextCursor("c1", "c1", addedCount = 5, seenCursors = emptySet()))
        assertNull("Seen cursor stops cycle", paginationNextCursor("c2", "c1", addedCount = 5, seenCursors = setOf("c1")))
        assertNull("Zero new messages stops runaway", paginationNextCursor("c1", "c2", addedCount = 0, seenCursors = emptySet()))
        assertNull("Blank cursor stops", paginationNextCursor("c1", "  ", addedCount = 5, seenCursors = emptySet()))
        assertNull("Null cursor stops", paginationNextCursor("c1", null, addedCount = 5, seenCursors = emptySet()))
    }

    @Test fun chatPageModelStopsUpwardAndDownwardPaginationOnStuckAndCyclicCursors() = runBlocking {
        FakeLife().use { life ->
            val store = FakeLife.Memory(life.pair())
            val client = MCPClient(store)
            val model = ChatPageModel({ store.held?.let { LifeAPI(client, it.pairingId) } }, ChatTarget(chat = "chat:whatsapp|birch-room"))
            var step = 0
            life.answer = {
                step++
                when (step) {
                    1 -> pageJson(listOf("m2" to "2026-12-25T10:02:00Z"), earlier = "c1")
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

            // readLater() also terminates cleanly on stuck/cyclic cursor.
            model.close()
            step = 0
            life.answer = {
                step++
                when (step) {
                    1 -> pageJson(listOf("m10" to "2026-12-25T10:10:00Z"), earlier = null, later = "l1")
                    2 -> pageJson(listOf("m11" to "2026-12-25T10:11:00Z"), earlier = null, later = "l2")
                    else -> pageJson(listOf("m12" to "2026-12-25T10:12:00Z"), earlier = null, later = "l1")
                }
            }
            model.open(around = "m10")
            assertTrue(model.hasLater)
            model.readLater()
            assertTrue(model.hasLater)
            model.readLater()
            assertFalse("Cyclic later cursor terminates pagination", model.hasLater)
            val requestsAfterLaterCycle = life.bodies.size
            model.readLater()
            assertEquals(requestsAfterLaterCycle, life.bodies.size)
        }
    }

    // #5489 ChatSends.draftActivity

    @Test fun draftActivityTracksWroteSinceRevisionStopAndIgnoresHandEditedAndTyped() {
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

        // Hand-edited and typed drafts must never deadlock as redrafting when wroteSince is set.
        val handEdited = wroteSince.copy(handEditedAt = "2026-12-25T10:01:00Z")
        assertFalse(sends.draftActivity(handEdited).isRedrafting)
        assertFalse(sends.draftActivity(handEdited).isBusy)
        val typed = wroteSince.copy(typed = true)
        assertFalse(sends.draftActivity(typed).isRedrafting)
        assertFalse(sends.draftActivity(typed).isBusy)

        // Stop suppresses redrafting for that exact cardVersion.
        sends.stopChange(wroteSince.requestForOwner, wroteSince.cardVersion)
        assertFalse(sends.draftActivity(wroteSince).isRedrafting)
        assertFalse(sends.draftActivity(wroteSince).isBusy)
        // New cardVersion is not suppressed by the old version's Stop.
        assertTrue(sends.draftActivity(wroteSince.copy(cardVersion = "v2")).isRedrafting)

        // Unstopped card version exercises fallbackSentChange, NOT_CHANGED, and REDOING without v1's Stop.
        val v2 = base.copy(cardVersion = "v2")
        assertTrue(sends.draftActivity(v2, fallbackSentChange = "Make it shorter").isRedrafting)

        // NOT_CHANGED revision is not busy; REDOING is redrafting.
        val notChanged = v2.copy(
            revision = RequestForOwner.Revision("2026-12-25T10:00:00Z", "shorter", RequestForOwner.Revision.State.NOT_CHANGED),
        )
        assertFalse(sends.draftActivity(notChanged).isBusy)
        val redoing = v2.copy(
            revision = RequestForOwner.Revision("2026-12-25T10:01:00Z", "shorter", RequestForOwner.Revision.State.REDOING),
        )
        assertTrue(sends.draftActivity(redoing).isRedrafting)
    }

    // #5409 Paged chat attachments

    @Test fun attachmentPagerAndChatPhotoItemsFilterHiddenDeletedMissingAndDedupe() {
        val single = AttachmentPager(count = 1, initialIndex = 3)
        assertFalse(single.isPaged)
        assertEquals(0, single.currentIndex)
        assertNull(single.positionLabel)

        val paged = AttachmentPager(count = 3, initialIndex = 1)
        assertTrue(paged.isPaged)
        assertEquals(1, paged.currentIndex)
        assertEquals("2 of 3", paged.positionLabel)
        assertEquals(0, AttachmentPager(count = 3, initialIndex = -4).currentIndex)
        assertEquals(2, AttachmentPager(count = 3, initialIndex = 99).currentIndex)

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

    private fun pageJson(messages: List<Pair<String, String>>, earlier: String?, later: String? = null): String {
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
        later?.let { fields["later"] = JsonPrimitive(it) }
        return Json.encodeToString(JsonObject.serializer(), JsonObject(fields))
    }
}
