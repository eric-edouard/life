package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.ui.RowHeights
import com.ericedouard.life.ui.isFarUp
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests for Order M8b (A211, A212, A214, A215, A217, A268, A269). */
class ChatPolishTest {
    private fun msg(
        id: String,
        epochSeconds: Long,
        fromMe: Boolean = false,
        text: String = "hi",
        kind: String = "text",
        reactions: List<ChatMessage.Reaction> = emptyList(),
        delivery: String? = null,
    ) = ChatMessage(
        id = id,
        chat = "chat:whatsapp|1@s.whatsapp.net",
        at = Instant.ofEpochSecond(epochSeconds),
        fromMe = fromMe,
        text = text,
        kind = kind,
        reactions = reactions,
        delivery = delivery,
    )

    @Test fun previewLinePrefersNewerReaction() {
        val last = ChatRow.Last("msg:1", Instant.ofEpochSecond(10), fromMe = true, preview = "Hello")
        val base = ChatRow(
            ref = "chat:whatsapp|1",
            source = "whatsapp",
            name = "Ana",
            isGroup = false,
            last = last,
        )
        assertEquals("You: Hello", base.previewLine)

        val reactedOneToOne = base.copy(
            reaction = ChatRow.Reaction(Instant.ofEpochSecond(20), "❤️", senderName = "Ana", onMessage = "msg:1"),
        )
        assertEquals("Reacted ❤️ to your message", reactedOneToOne.previewLine)

        val reactedGroupNamed = reactedOneToOne.copy(isGroup = true)
        assertEquals("Ana reacted ❤️ to your message", reactedGroupNamed.previewLine)

        val reactedGroupUnnamed = reactedOneToOne.copy(
            isGroup = true,
            reaction = ChatRow.Reaction(Instant.ofEpochSecond(20), "👍", senderName = null, onMessage = "msg:1"),
        )
        assertEquals("Reacted 👍 to your message", reactedGroupUnnamed.previewLine)
    }

    @Test fun hourQuietGapOpensPauseLineSameDay() {
        val midday = Instant.parse("2026-12-24T12:00:00Z").epochSecond
        val m1 = msg("msg:1", midday)
        val m2 = msg("msg:2", midday + 3_599L)
        val m3 = msg("msg:3", midday + 3_599L + 3_600L)
        val rows = messageRows(listOf(m1, m2, m3), firstUnread = emptySet(), zone = ZoneOffset.UTC)
        assertFalse(rows[0].isPause)
        assertFalse("59m59s must not open a pause line", rows[1].isPause)
        assertTrue("1h quiet on same day opens a pause line", rows[2].isPause)
        assertTrue(rows[2].opensRun)

        val today = LocalDate.of(2026, 12, 24)
        assertEquals("Today 19:46", pauseLine(today, today, "19:46"))
        assertEquals("Yesterday 08:15", pauseLine(today.minusDays(1), today, "08:15"))
        assertEquals("Thu 3 Dec 14:00", pauseLine(LocalDate.of(2026, 12, 3), today, "14:00"))
    }

    @Test fun deliveryCaptionMapsKnownStatesAndOnlyNewestOwnGetsIt() {
        assertEquals("Sent", deliveryCaption("sent"))
        assertEquals("Delivered", deliveryCaption("delivered"))
        assertEquals("Read", deliveryCaption("read"))
        assertNull(deliveryCaption("unknown"))
        assertNull(deliveryCaption(null))

        val messages = listOf(
            msg("msg:1", 10, fromMe = true, delivery = "read"),
            msg("msg:2", 20, fromMe = false, delivery = null),
            msg("msg:3", 30, fromMe = true, delivery = "delivered"),
            msg("msg:4", 40, fromMe = true, kind = "system", delivery = null),
        )
        assertEquals("msg:3", captionedMessageId(messages, ChatSends(object : ChatSendDoor {
            override suspend fun askAndSend(card: OwnerComposedMessage, isReachable: () -> Boolean, sameSecond: () -> List<String>, asked: (String, String) -> Unit) = ChatAnswerEnd.OutOfReach
            override suspend fun answerCard(ref: String, cardVersion: String, isReachable: () -> Boolean) = ChatAnswerEnd.OutOfReach
        })))
    }

    @Test fun newReactionKeyIgnoresOwnReactions() {
        val before = msg("msg:1", 10, fromMe = true, reactions = listOf(ChatMessage.Reaction("❤️", count = 1, mine = false)))
        val ownAdded = msg("msg:1", 10, fromMe = true, reactions = listOf(ChatMessage.Reaction("❤️", count = 2, mine = true)))
        assertNull("owner's own reaction must never trigger pill", newReactionKey(before, ownAdded))

        val otherAdded = msg("msg:1", 10, fromMe = true, reactions = listOf(ChatMessage.Reaction("❤️", count = 2, mine = false)))
        assertEquals("❤️", newReactionKey(before, otherAdded))
    }

    @Test fun waitingPillPrioritizesMessagesReactionDraftAndArrow() {
        val messages = waitingPill(
            newMessagesCount = 2, reactionKey = "❤️", hasDraft = true,
            showsSends = false, isAtFoot = false, isAtNewest = false, isHeadedToFoot = false, isFarUp = true,
        )
        assertEquals(WaitingPill.Messages(2), messages)
        assertEquals("2 new messages", messages!!.label)
        assertEquals("1 new message", WaitingPill.Messages(1).label)

        val reaction = waitingPill(
            newMessagesCount = 0, reactionKey = "❤️", hasDraft = true,
            showsSends = false, isAtFoot = false, isAtNewest = false, isHeadedToFoot = false, isFarUp = true,
        )
        assertEquals(WaitingPill.Reaction("❤️"), reaction)
        assertEquals("❤️ to your message", reaction!!.label)
        assertEquals("Goes to the message", reaction.hint)

        val draft = waitingPill(
            newMessagesCount = 0, reactionKey = null, hasDraft = true,
            showsSends = false, isAtFoot = false, isAtNewest = true, isHeadedToFoot = false, isFarUp = false,
        )
        assertEquals(WaitingPill.Draft, draft)
        assertEquals("Draft ready", draft!!.label)

        assertNull(
            waitingPill(
                newMessagesCount = 0, reactionKey = null, hasDraft = true,
                showsSends = true, isAtFoot = false, isAtNewest = true, isHeadedToFoot = false, isFarUp = false,
            ),
        )

        val arrow = waitingPill(
            newMessagesCount = 0, reactionKey = null, hasDraft = false,
            showsSends = false, isAtFoot = false, isAtNewest = false, isHeadedToFoot = false, isFarUp = true,
        )
        assertEquals(WaitingPill.Nothing, arrow)
        assertNull(arrow!!.label)

        assertNull(
            waitingPill(
                newMessagesCount = 0, reactionKey = null, hasDraft = false,
                showsSends = false, isAtFoot = false, isAtNewest = true, isHeadedToFoot = false, isFarUp = true,
            ),
        )
    }

    @Test fun newCountLeavesOutHisOwnMessagesFromAnotherDevice() {
        val newestFirst = listOf(msg("4", 4), msg("3", 3, fromMe = true), msg("2", 2), msg("1", 1))
        assertEquals(2, newCount(newestFirst, "1"))
        assertEquals(1, newCount(newestFirst, "2"))
        assertEquals(0, newCount(newestFirst, "4"))
        assertEquals(0, newCount(newestFirst, "gone"))
        assertEquals(0, newCount(newestFirst, null))
    }

    @Test fun theArrowComesPastAScreenAndLeavesWellUnderOne() {
        assertFalse(isFarUp(wasFarUp = false, belowPx = 1000, screenPx = 1000))
        assertTrue(isFarUp(wasFarUp = false, belowPx = 1001, screenPx = 1000))
        assertTrue(isFarUp(wasFarUp = true, belowPx = 800, screenPx = 1000))
        assertFalse(isFarUp(wasFarUp = true, belowPx = 750, screenPx = 1000))
        assertFalse(isFarUp(wasFarUp = true, belowPx = 500, screenPx = 0))
    }

    @Test fun rowsOutOfSightCountAsTallAsTheyWereDrawn() {
        val heights = RowHeights()
        // Four short rows at the foot, then one a screen tall.
        heights.note(listOf("a" to 50, "b" to 50, "c" to 50, "d" to 50))
        heights.note(listOf("tall" to 1000))
        val keys = listOf("a", "b", "c", "d", "tall")
        assertEquals(200, heights.below(4, keys::getOrNull))
        assertEquals(1200, heights.below(5, keys::getOrNull))
        assertEquals("never drawn: the usual row", 1200 + 240, heights.below(6, keys::getOrNull))
        assertEquals(0, RowHeights().below(3, keys::getOrNull))
    }

    @Test fun mentionRunsSplitsAndRespectsWordBoundaries() {
        val runs = mentionRuns(
            "Hi @Ana_2 and @Ana, meet @Ben!",
            listOf(ChatMessage.Mention("Ana"), ChatMessage.Mention("Ben")),
        )
        assertEquals(
            listOf(
                TextRun("Hi @Ana_2 and ", isMention = false),
                TextRun("@Ana", isMention = true),
                TextRun(", meet ", isMention = false),
                TextRun("@Ben", isMention = true),
                TextRun("!", isMention = false),
            ),
            runs,
        )
        assertEquals(listOf(TextRun("Plain text", isMention = false)), mentionRuns("Plain text", emptyList()))
    }

    @Test fun chatMessageDecodesMentionsAndDefaultsEmpty() {
        val withMentions = LifeAPI.json.decodeFromString<ChatMessage>(
            """{"id":"msg:1","chat":"chat:whatsapp|1","at":"2026-12-24T12:00:00Z","text":"Hi @Ana","mentions":[{"name":"Ana"}]}""",
        )
        assertEquals(listOf(ChatMessage.Mention("Ana")), withMentions.mentions)

        val withoutMentions = LifeAPI.json.decodeFromString<ChatMessage>(
            """{"id":"msg:2","chat":"chat:whatsapp|1","at":"2026-12-24T12:00:00Z","text":"Plain"}""",
        )
        assertTrue(withoutMentions.mentions.isEmpty())
    }
}
