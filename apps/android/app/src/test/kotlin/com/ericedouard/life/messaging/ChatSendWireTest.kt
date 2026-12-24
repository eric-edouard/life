package com.ericedouard.life.messaging

import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.ThreadFile
import com.ericedouard.life.connector.readChatList
import com.ericedouard.life.connector.readChatPage
import java.io.File
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Ported from `ChatWireTests.swift` and `ChatSendsTests.swift` wire cases, verified against `fixtures/wire/life/`. */
class ChatSendWireTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory(life.pair())
    private val api = LifeAPI(MCPClient(store), store.held!!.pairingId)
    private val ben = ChatRef("whatsapp", "33600000001@s.whatsapp.net")
    private val photo = ThreadFile(id = "up_1", name = "Photo.jpg", type = "image/jpeg")

    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name.json").readText()
    private fun msg(n: Int) = MessageRef("whatsapp", "whatsapp:${ben.key}/$n")

    @After fun stop() = life.close()

    @Test fun chatMessageAndPersonRefsParseOnce() {
        val message = MessageRef.parse("msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/3EB0|x")
        assertNotNull(message)
        assertEquals("whatsapp", message!!.source)
        assertEquals("whatsapp:33600000001@s.whatsapp.net/3EB0|x", message.id)
        assertNull(MessageRef.parse("msg:|x"))
        assertNull(MessageRef.parse("chat:a|b"))

        val room = ChatRef.parse("chat:line|!abc:life.local")
        assertNotNull(room)
        assertEquals("line", room!!.source)
        assertEquals("!abc:life.local", room.key)
        assertEquals("chat:line|!abc:life.local", room.description)
        assertNull(ChatRef.parse("chat:line"))
        assertNull(ChatRef.parse("msg:line|x"))
        assertTrue(ben.holds(msg(2)))
        assertFalse(ChatRef("telegram", "4400000001").holds(msg(2)))

        assertEquals(ChatPageTarget.Person("person:ben"), ChatPageTarget.parse("person:ben"))
        assertEquals(ChatPageTarget.Chat(ben), ChatPageTarget.parse(ben.description))
        assertNull(ChatPageTarget.parse("person:"))
        assertNull(ChatPageTarget.parse("org:acme"))
    }

    /** Regression case `typed-card-bare-message-ids`: reply names bare read id, never `msg:` ref. */
    @Test fun aReplyNamesItsMessageByItsReadId() {
        val slot = ComposerStore.Slot<String>(target = ComposerTarget.Reply(msg(2))).withText("Yes")
        val card = slot.ownerComposedMessage(into = ben, isTranslated = false, files = emptyList(), newest = msg(3))!!
        val typed = card.toTypedJson()
        val draft = typed["draft"]!!.jsonObject
        assertEquals("whatsapp:33600000001@s.whatsapp.net/2", draft["onMessage"]!!.jsonPrimitive.content)
        assertEquals(ComposerTarget.Reply(msg(2)), card.returned.target)
    }

    /** Regression case `typed-card-files-only-no-text`: files-only send carries no `text` or `bubbles`. */
    @Test fun aFilesOnlySendCarriesNoText() {
        val card = ComposerStore.Slot<String>(attachments = listOf("up_1"))
            .ownerComposedMessage(into = ben, isTranslated = false, files = listOf(photo), newest = msg(3))!!
        val draft = card.toTypedJson()["draft"]!!.jsonObject
        assertNull(draft["text"])
        assertNull(draft["bubbles"])
        assertEquals(1, draft["files"]!!.jsonArray.size)
        assertEquals(listOf(""), card.words)
    }

    @Test fun reactionEditAndForwardShapes() {
        val reaction = OwnerComposedMessage.reaction("❤️", ben, msg(5))
        assertFalse(reaction.requiresSeenUpTo)
        assertNull(reaction.seenUpTo)
        val reactionDraft = reaction.toTypedJson()["draft"]!!.jsonObject
        assertEquals("❤️", reactionDraft["reaction"]!!.jsonPrimitive.content)
        assertEquals(msg(5).id, reactionDraft["onMessage"]!!.jsonPrimitive.content)
        assertNull(reactionDraft["text"])

        val edit = OwnerComposedMessage.edit(msg(6), ben, "Fixed", null, listOf(ComposerBubble("Fixed")))
        assertFalse(edit.requiresSeenUpTo)
        assertNull(edit.seenUpTo)
        val editDraft = edit.toTypedJson()["draft"]!!.jsonObject
        assertEquals(msg(6).id, editDraft["replacesMessage"]!!.jsonPrimitive.content)
        assertEquals("Fixed", editDraft["text"]!!.jsonPrimitive.content)

        val fwd = OwnerComposedMessage.forward(msg(7), "abcd", into = ben, seenUpTo = msg(9))
        assertTrue(fwd.requiresSeenUpTo)
        val fwdJson = fwd.toTypedJson()
        assertEquals(msg(9).description, fwdJson["seenUpTo"]!!.jsonPrimitive.content)
        assertEquals(msg(7).description, fwdJson["draft"]!!.jsonObject["forwards"]!!.jsonObject["message"]!!.jsonPrimitive.content)
        assertEquals("abcd", fwdJson["draft"]!!.jsonObject["forwards"]!!.jsonObject["digest"]!!.jsonPrimitive.content)
    }

    @Test fun forwardDigestMatchesJsStringEscaping() {
        // Matches Node crypto: sha256(JSON.stringify(["hello \"world\"\nline", sha256([1,2,3])]))
        val digest = ForwardDigest.of("  \uFFFChello \"world\"\nline  ", listOf(byteArrayOf(1, 2, 3)))
        assertEquals("0f94ce007c44043b5fdaaef75695ffec5dbfc7bcb5a7217232fbd16ac49aaf0f", digest)
    }

    @Test fun everyNewAnswerDecodes() {
        val json = Json { ignoreUnknownKeys = true }
        val typed = json.decodeFromString<OwnerMessageSubmission>(fixture("submit_request_for_owner_typed"))
        assertEquals("dec_000000000001", typed.ref)
        assertEquals("0000000000000001", typed.cardVersion)

        assertEquals(true, json.decodeFromString<ChatActAnswer>(fixture("act_in_chat_done")).done)
        assertNotNull(json.decodeFromString<ChatActAnswer>(fixture("act_in_chat_skipped")).skipped)
        assertNotNull(json.decodeFromString<ChatActAnswer>(fixture("act_in_chat_unsure")).unsure)
        assertNotNull(json.decodeFromString<ChatActAnswer>(fixture("act_in_chat_refused")).refused)

        assertNull(ChatAct.read(msg(1), ben, isOn = true, isTaken = false))
        assertNull(ChatAct.read(msg(1), ben, isOn = false, isTaken = true))
        assertNull(ChatAct.read(null, ben, isOn = true, isTaken = true))
        assertNotNull(ChatAct.read(msg(1), ben, isOn = true, isTaken = true))
    }

    @Test fun chatPagesDecodeSendViaAndSentByCard() = runBlocking {
        life.answer = { fixture("read_messaging_chat_page_person") }
        val page = api.readChatPage(ChatTarget(person = "person:ben"))
        assertEquals(
            listOf("chat:telegram|4400000001", "chat:whatsapp|33600000001@s.whatsapp.net"),
            page.chat.sendVia,
        )
        assertTrue(page.messages.any { it.sentByCard == "dec_00000000000c" })
    }

    @Test fun aPageDecodesWhatItsChatTakesAndItsOpenCard() = runBlocking {
        life.answer = { fixture("read_messaging_chat_page_draft") }
        val page = api.readChatPage(ChatTarget(chat = ben.description))
        val card = page.drafts.single()
        assertEquals("dec_000000000001", card.requestForOwner)
        assertEquals("0104321d383d0c65", card.cardVersion)
        assertEquals(listOf("Perfect, see you there"), card.draft?.bubbleWords)
        assertEquals(listOf("Send", "Don't send"), card.options.map { it.label })
        assertEquals("mat_000000000001", card.matter)
        assertTrue(card.isRevisable)
        assertTrue(card.canRevise)
    }

    @Test fun aChatPageDraftDecodesItsEditsAndRevision() = runBlocking {
        life.answer = { fixture("read_messaging_chat_page_draft_revising") }
        val page = api.readChatPage(ChatTarget(chat = ben.description))
        val card = page.drafts.single()
        assertEquals(listOf("Shorter", "Warmer"), card.edits)
        assertEquals("Shorter", card.revision?.words)
        assertEquals(RequestForOwner.Revision.State.REDOING, card.revision?.state)
        assertFalse("cannot revise while redoing", card.canRevise)

        // Unknown fields / malformed sibling draft do not drop the page or valid draft.
        life.answer = {
            fixture("read_messaging_chat_page_draft_quick_edits").replace(
                "\"drafts\": [",
                "\"drafts\": [{\"broken\":true},",
            )
        }
        val tolerant = api.readChatPage(ChatTarget(chat = ben.description))
        assertEquals(1, tolerant.drafts.size)
        assertTrue(tolerant.drafts.single().canRevise)
    }

    @Test fun chatListsDecodeSendsFromHere() = runBlocking {
        life.answer = { fixture("read_chat_list") }
        val list = api.readChatList(isArchived = false, isByPerson = false)
        assertEquals(false, list.sendsFromHere)

        life.answer = { fixture("read_chat_list").replace("\"sendsFromHere\": false", "\"sendsFromHere\": true") }
        val allowed = api.readChatList(isArchived = false, isByPerson = false)
        assertEquals(true, allowed.sendsFromHere)
    }
}
