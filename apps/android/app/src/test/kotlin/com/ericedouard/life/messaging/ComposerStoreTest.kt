package com.ericedouard.life.messaging

import com.ericedouard.life.files.ThreadFile
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Ported from `ComposerStoreTests.swift` (without translation calls) and `ChatSendsTests.swift` composer cases. */
class ComposerStoreTest {
    private val ben = ChatRef("whatsapp", "33600000001@s.whatsapp.net")
    private val telegram = ChatRef("telegram", "4400000001")
    private val miraTarget = ChatPageTarget.Chat(ChatRef("whatsapp", "mira"))
    private val benTarget = ChatPageTarget.Person("person:ben")
    private val photo = ThreadFile(id = "up_1", name = "Photo.jpg", type = "image/jpeg")

    private fun msg(n: Int, chat: ChatRef = ben) = MessageRef(chat.source, "${chat.source}:${chat.key}/$n")
    private fun chatMsg(n: Int, atSeconds: Long, chat: ChatRef = ben) =
        ChatMessage(id = msg(n, chat).description, chat = chat.description, at = Instant.ofEpochSecond(atSeconds))

    /** Regression case `dictated-send-same-message`: Send pressed on a dictation stands for what he saw then. */
    @Test fun aDictatedSendStandsForWhatHeSawOnly() {
        val slot = ComposerStore.Slot<String>()
        val stake = slot.sendStake(ben, emptyList())
        assertEquals(stake, slot.sendStake(ben, emptyList()))
        val changed = listOf(
            slot.sendStake(telegram, emptyList()),
            slot.sendStake(ben, listOf("photo-1")),
            slot.copy(bubbles = listOf(ComposerBubble("The one before"))).sendStake(ben, emptyList()),
            slot.copy(target = ComposerTarget.Reply(msg(1))).sendStake(ben, emptyList()),
        )
        assertTrue(changed.none { it == stake })
    }

    /** Regression case `composer-words-per-owner`: slots stay apart, drop when empty, and clear on `startOver()`. */
    @Test fun eachChatKeepsItsOwnComposer() {
        val store = ComposerStore<String>()
        val reply = MessageRef.parse("msg:whatsapp|whatsapp:mira/1")!!
        store[miraTarget] = store[miraTarget].withText("See you").copy(
            attachments = listOf("photo-1"),
            target = ComposerTarget.Reply(reply),
        )
        store[benTarget] = store[benTarget].copy(bubbles = listOf(ComposerBubble("Running late"), ComposerBubble("Sorry")))

        assertEquals("See you", store[miraTarget].text)
        assertEquals(listOf("photo-1"), store[miraTarget].attachments)
        assertEquals(ComposerTarget.Reply(reply), store[miraTarget].target)
        assertTrue(store[miraTarget].rows.isEmpty())
        assertEquals(listOf("Running late"), store[benTarget].rows)
        assertEquals("Sorry", store[benTarget].text)

        // Late upload lands in Mira's slot only.
        store[miraTarget] = store[miraTarget].copy(attachments = store[miraTarget].attachments + "file-2")
        assertEquals(listOf("photo-1", "file-2"), store[miraTarget].attachments)
        assertTrue(store[benTarget].attachments.isEmpty())

        // `seenUpTo` alone keeps no slot.
        store[benTarget] = store[benTarget].copy(bubbles = emptyList(), seenUpTo = reply)
        assertEquals(setOf(miraTarget), store.chats)

        // Pairing change drops every slot.
        store.startOver()
        assertTrue(store.chats.isEmpty())
        assertEquals("", store[miraTarget].text)
    }

    /** Regression case `outgoing-translation-exact` (pure half): blank bubbles skipped; untranslated mutes send. */
    @Test fun whatGoesIsExactlyWhatIsShown() {
        val blankSkipped = ComposerStore.Slot<String>(bubbles = listOf(ComposerBubble("On my way"), ComposerBubble("  ")))
        assertEquals(listOf(ComposerBubble.Outgoing("On my way", null)), blankSkipped.outgoing(isTranslated = false))
        assertNull(blankSkipped.outgoing(isTranslated = true))

        val done = ComposerBubble(
            words = "On my way",
            translated = "Je suis en route",
            translatedFrom = "On my way",
            backTranslation = "I am on the way",
        )
        val pending = ComposerBubble(words = "See you soon!", translated = "À bientôt", translatedFrom = "See you soon")
        assertNull(ComposerStore.Slot<String>(bubbles = listOf(done, pending)).outgoing(isTranslated = true))
        assertEquals(ComposerBubble.Outgoing("See you soon!", null), pending.shown(isTranslated = true))
        assertEquals(
            listOf(ComposerBubble.Outgoing("Je suis en route", "On my way")),
            ComposerStore.Slot<String>(bubbles = listOf(done)).outgoing(isTranslated = true),
        )
    }

    @Test fun theCardCarriesExactlyWhatIsShown() {
        val oneSlot = ComposerStore.Slot<String>(
            bubbles = listOf(ComposerBubble(words = "On my way", translated = "กำลังไป", translatedFrom = "On my way")),
        )
        val one = oneSlot.ownerComposedMessage(into = ben, isTranslated = true, files = emptyList(), newest = msg(3))
        assertNotNull(one)
        assertEquals("กำลังไป", one!!.draft.text)
        assertEquals("On my way", one.draft.translation)
        assertNull(one.draft.bubbles)
        assertEquals(msg(3), one.seenUpTo)

        val multiSlot = ComposerStore.Slot<String>(
            bubbles = listOf(ComposerBubble("Parfait"), ComposerBubble("à 8h alors")),
            seenUpTo = msg(2),
        )
        val two = multiSlot.ownerComposedMessage(into = ben, isTranslated = false, files = emptyList(), newest = msg(3))
        assertNotNull(two)
        assertEquals(listOf("Parfait", "à 8h alors"), two!!.draft.bubbles)
        assertNull(two.draft.text)
        assertEquals(msg(2), two.seenUpTo)

        // Changing words mutes translated send until retranslated.
        assertNull(oneSlot.withText("On my way now").ownerComposedMessage(into = ben, isTranslated = true, files = emptyList(), newest = null))

        // Returned sends go before what was typed since.
        val later = ComposerStore.Slot<String>().withText("Also").giveBack(listOf(one.returned, two.returned)) { it.id }
        assertEquals(listOf("On my way", "Parfait", "à 8h alors", "Also"), later.bubbles.map { it.words })
    }

    @Test fun aGivenBackSendComesBackAsComposed() {
        val bubble = ComposerBubble(
            words = "On my way",
            translated = "ไปแล้วนะ",
            translatedFrom = "On my way",
            backTranslation = "Going now",
        )
        val slot = ComposerStore.Slot<String>(bubbles = listOf(bubble), target = ComposerTarget.Reply(msg(2)))
        val sent = slot.ownerComposedMessage(into = ben, isTranslated = true, files = listOf(photo), newest = msg(3))!!
        assertEquals("On my way", sent.draft.translation)

        val back = ComposerStore.Slot<String>(seenUpTo = msg(5)).giveBack(listOf(sent.returned)) { it.id }
        assertEquals(slot.bubbles, back.bubbles)
        assertEquals(listOf("up_1"), back.attachments)
        assertEquals(ComposerTarget.Reply(msg(2)), back.target)
        assertNull("giveBack must clear seenUpTo", back.seenUpTo)

        val again = back.ownerComposedMessage(into = ben, isTranslated = true, files = listOf(photo), newest = msg(9))!!
        assertEquals(sent.draft, again.draft)
        assertEquals(msg(9), again.seenUpTo)

        // Photo alone brings back no empty bubble.
        val photoOnly = ComposerStore.Slot<String>(attachments = listOf("up_1"))
            .ownerComposedMessage(into = ben, isTranslated = false, files = listOf(photo), newest = msg(3))!!
        val given = ComposerStore.Slot<String>().giveBack(listOf(photoOnly.returned)) { it.id }
        assertTrue(given.bubbles.isEmpty())
        assertEquals(listOf("up_1"), given.attachments)
    }

    @Test fun editSavesAndRestoresPreviousDraftAndEnforcesRules() {
        val initial = ComposerStore.Slot<String>(
            bubbles = listOf(ComposerBubble("Unfinished reply")),
            attachments = listOf("up_1"),
            target = ComposerTarget.Reply(msg(1)),
            seenUpTo = msg(2),
        )
        val editing = initial.edit(msg(4), ben, "Original words")
        assertEquals("Original words", editing.text)
        assertEquals(ComposerTarget.EditMessage(msg(4), ben), editing.target)
        assertTrue(editing.attachments.isEmpty())

        val editMsg = editing.ownerComposedMessage(into = telegram, isTranslated = false, files = emptyList(), newest = msg(9))!!
        assertEquals(ben, editMsg.chat)
        assertEquals(msg(4).id, editMsg.draft.replacesMessage)
        assertNull("edits carry no seenUpTo", editMsg.seenUpTo)

        // Edit with files or >1 bubble is refused.
        assertNull(editing.ownerComposedMessage(into = ben, isTranslated = false, files = listOf(photo), newest = null))
        val multiEdit = editing.copy(bubbles = listOf(ComposerBubble("One"), ComposerBubble("Two")))
        assertNull(multiEdit.ownerComposedMessage(into = ben, isTranslated = false, files = emptyList(), newest = null))

        // Cancelling or sending the edit restores what was there before.
        val restored = editing.clear()
        assertEquals("Unfinished reply", restored.text)
        assertEquals(listOf("up_1"), restored.attachments)
        assertEquals(ComposerTarget.Reply(msg(1)), restored.target)
        assertEquals(msg(2), restored.seenUpTo)

        // Too many bubbles (> 6) cannot send.
        val seven = ComposerStore.Slot<String>(bubbles = (1..7).map { ComposerBubble("b$it") })
        assertNull(seven.ownerComposedMessage(into = ben, isTranslated = false, files = emptyList(), newest = msg(1)))
    }

    @Test fun seenUpToAndSameSecondStayInTargetChat() {
        val messages = listOf(
            chatMsg(10, 1_000L, telegram),
            chatMsg(11, 1_000L, ben),
            chatMsg(12, 1_000L, ben),
            chatMsg(13, 1_001L, ben),
            chatMsg(20, 5_000L, telegram), // newer message on the other chat of the merged page!
        )
        val pageChat = PageChat(
            name = "Ben",
            merged = listOf(
                PageChat.Member(ref = telegram.description, last = ChatRow.Newest(msg(20, telegram).description, Instant.ofEpochSecond(5_000L))),
                PageChat.Member(ref = ben.description, last = ChatRow.Newest(msg(13, ben).description, Instant.ofEpochSecond(1_001L))),
            ),
            sendVia = listOf(telegram.description, ben.description),
        )
        // Newest in ben is msg(13), NOT telegram's msg(20).
        assertEquals(msg(13, ben), ChatComposerRules.newestIn(ben, messages, pageChat))
        // Same second includes only other messages in the same chat and floor second.
        assertEquals(listOf(msg(12, ben).description), ChatComposerRules.sameSecondOf(msg(11, ben), messages))
        assertTrue(ChatComposerRules.sameSecondOf(msg(13, ben), messages).isEmpty())

        // Fallback to merged member's last.id when no messages of a quieter chat are drawn.
        val quietOnly = listOf(chatMsg(20, 5_000L, telegram))
        assertEquals(msg(13, ben), ChatComposerRules.newestIn(ben, quietOnly, pageChat))

        // First keystroke captures seenUpTo; subsequent keystrokes keep it; network pick switches it to picked chat's newest.
        val typed = ChatComposerRules.onTextChanged(ComposerStore.Slot<String>(), "H", ben, messages, pageChat)
        assertEquals(msg(13, ben), typed.seenUpTo)
        val typedMore = ChatComposerRules.onTextChanged(typed, "Hi", telegram, messages, pageChat)
        assertEquals(msg(13, ben), typedMore.seenUpTo)
        val switched = ChatComposerRules.onNetworkPicked(typedMore, telegram, messages, pageChat)
        assertEquals(msg(20, telegram), switched.seenUpTo)
    }

    @Test fun sendsThroughKeepsBegunChatAcrossNewerMessages() {
        val pageChat = PageChat(
            name = "Ben",
            merged = listOf(
                PageChat.Member(
                    ref = telegram.description,
                    last = ChatRow.Newest(msg(20, telegram).description, Instant.ofEpochSecond(5_000L)),
                    lastIncoming = ChatRow.Newest(msg(20, telegram).description, Instant.ofEpochSecond(5_000L)),
                ),
                PageChat.Member(
                    ref = ben.description,
                    last = ChatRow.Newest(msg(13, ben).description, Instant.ofEpochSecond(1_001L)),
                    lastIncoming = ChatRow.Newest(msg(13, ben).description, Instant.ofEpochSecond(1_001L)),
                ),
            ),
            sendVia = listOf(telegram.description, ben.description),
        )
        assertEquals(listOf(telegram, ben), ChatComposerChoices.sendChoices(pageChat))
        // Without begun, goes where latest incoming came.
        assertEquals(telegram, ChatComposerChoices.sendsThrough(pageChat, begun = null))
        // With begun on ben, stays on ben even though telegram is newer.
        assertEquals(ben, ChatComposerChoices.sendsThrough(pageChat, begun = msg(13, ben)))
    }
}
