package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.ChatOpen
import com.ericedouard.life.connector.ChatRow
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.PageChat
import com.ericedouard.life.evidence.EvidencePage
import com.ericedouard.life.pageOf
import java.io.File
import java.nio.file.Files
import java.time.Instant
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests for all 5 Messaging verifier polish fixes (A230, A234, A235, #5377, #5134). */
class MessagingVerifierPolishTest {
    private val wa = ChatRef("whatsapp", "5550001@s.whatsapp.net")
    private val tg = ChatRef("telegram", "5550002")
    private val now = Instant.ofEpochSecond(1_700_000_000L)

    private fun wireChatList(): String {
        val obj = Json.parseToJsonElement(File("../../../fixtures/wire/life/read_chat_list.json").readText()) as JsonObject
        val networks = JsonArray(
            listOf(
                JsonObject(
                    mapOf(
                        "source" to JsonPrimitive("whatsapp"),
                        "label" to JsonPrimitive("WhatsApp"),
                        "state" to JsonPrimitive("ready"),
                    ),
                ),
            ),
        )
        return JsonObject(
            obj + mapOf(
                "chats" to JsonArray(emptyList()),
                "networks" to networks,
                "owner" to JsonObject(mapOf("sendsFromHere" to JsonPrimitive(true))),
            ),
        ).toString()
    }

    /** 1. A230: `MayHaveGone` forward lock persists across sheet dismiss/reopen and restarts, and clears on `forget()`. */
    @Test fun forwardMayHaveGonePersistsAcrossReopenAndClearsOnForget() = runBlocking {
        val dir = Files.createTempDirectory("unsure-forwards-test").toFile()
        try {
            val storeFile = File(dir, "unsure-forwards.json")
            FakeLife().use { life ->
                life.answer = { name ->
                    if (name == "read_chat_list") wireChatList() else """{"ok":true}"""
                }
                var sendCalls = 0
                val door = object : ChatSendDoor {
                    override suspend fun askAndSend(
                        card: OwnerComposedMessage,
                        isReachable: () -> Boolean,
                        sameSecond: () -> List<String>,
                        asked: (ref: String, cardVersion: String) -> Unit,
                    ): ChatAnswerEnd {
                        sendCalls += 1
                        return ChatAnswerEnd.Answered("dec_fwd_1", ActionState.Failed(ActionFailure.of(CallError.TimedOut)))
                    }

                    override suspend fun answerCard(ref: String, cardVersion: String, isReachable: () -> Boolean): ChatAnswerEnd =
                        ChatAnswerEnd.OutOfReach
                }
                val creds = FakeLife.Memory(life.pair())
                val client = MCPClient(creds)
                val msg = ChatMessage(
                    id = "msg:whatsapp|whatsapp:${wa.key}/7",
                    chat = wa.description,
                    at = now,
                    fromMe = true,
                    text = "See you at 8",
                )

                val firstChats = Chats(
                    api = { creds.held?.let { LifeAPI(client, it.pairingId) } },
                    sendDoor = door,
                    unsureForwardsFile = storeFile,
                ) { true }
                firstChats.list.refresh()

                val end = firstChats.forward(msg, into = wa, seen = emptyList())
                assertTrue(end is ChatAnswerEnd.Answered)
                assertEquals(1, sendCalls)
                assertEquals("May have gone. Check WhatsApp.", firstChats.unsureForwardReason(msg.id, wa))
                assertNull(firstChats.unsureForwardReason(msg.id, tg))

                // Simulate sheet dismiss/reopen and fresh process reading the persisted file.
                val reopenedChats = Chats(
                    api = { creds.held?.let { LifeAPI(client, it.pairingId) } },
                    sendDoor = door,
                    unsureForwardsFile = storeFile,
                ) { true }
                reopenedChats.list.refresh()
                val persisted = reopenedChats.unsureForwardReason(msg.id, wa)
                assertEquals("May have gone. Check WhatsApp.", persisted)

                val freshSheet = forwardSendStateFor(ForwardSendState(), persisted)
                assertTrue(freshSheet.isUnsure)
                assertFalse(freshSheet.canSend(isReachable = true))
                assertNull(freshSheet.tryBeginSend(isReachable = true))
                assertEquals("May have gone. Check WhatsApp.", freshSheet.refusal)

                // A direct call to forward() also refuses to send a duplicate card.
                val blocked = reopenedChats.forward(msg, into = wa, seen = emptyList())
                assertEquals(ChatAnswerEnd.NotAsked("May have gone. Check WhatsApp."), blocked)
                assertEquals(1, sendCalls)

                // Unpairing clears both memory and disk.
                reopenedChats.forget()
                assertNull(reopenedChats.unsureForwardReason(msg.id, wa))
                assertFalse(storeFile.exists())
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    /** 2. A234: `chatOpenLinks` returns one safe open link for every distinct merged network, newest first. */
    @Test fun chatOpenLinksReturnsEveryDistinctMergedNetworkAndSkipsBlankSms() {
        val waOpen = ChatOpen("Open in WhatsApp", "whatsapp://send?phone=5550001")
        val waOlderOpen = ChatOpen("Open in WhatsApp", "whatsapp://send?phone=5550009")
        val tgOpen = ChatOpen("Open in Telegram", "tg://resolve?domain=patsample")
        val blankSms = ChatOpen("Open in iMessage", "sms:/open?addresses=+5550001")
        val merged = PageChat(
            person = "person:pat",
            name = "Pat Sample",
            merged = listOf(
                PageChat.Member(wa.description, ChatRow.Newest("m1", now.minusSeconds(120)), open = waOlderOpen),
                PageChat.Member("chat:whatsapp|5550009@s.whatsapp.net", ChatRow.Newest("m2", now.minusSeconds(60)), open = waOpen),
                PageChat.Member(tg.description, ChatRow.Newest("m3", now), open = tgOpen),
                PageChat.Member("chat:imessage|+5550001", ChatRow.Newest("m4", now.plusSeconds(10)), open = blankSms),
            ),
        )

        val links = chatOpenLinks(merged)
        assertEquals(listOf("telegram", "whatsapp"), links.map { it.network })
        assertEquals(listOf(tgOpen, waOpen), links.map { it.open })

        val single = PageChat(ref = wa.description, name = "Pat Sample", open = waOpen)
        assertEquals(listOf(ChatNetworkOpen("whatsapp", waOpen)), chatOpenLinks(single))
    }

    /** 3. A235: 1:1 chats with a known person/org open `PersonPage`; groups and unknown chats open `ChatInfo`. */
    @Test fun chatHeadActionRoutesOneToOneToPersonAndGroupToChatInfo() {
        val oneToOne = PageChat(ref = wa.description, person = "person:pat", name = "Pat Sample", isGroup = false)
        assertEquals(
            ChatHeadAction.OpenPerson("person:pat", "Pat Sample", ChatTarget(chat = wa.description)),
            chatHeadAction(oneToOne, ChatTarget(chat = wa.description)),
        )

        val oneToOneViaNotify = PageChat(
            ref = wa.description,
            person = null,
            name = "Pat Sample",
            isGroup = false,
            personNotify = PageChat.PersonNotify("person:pat"),
        )
        assertEquals(
            ChatHeadAction.OpenPerson("person:pat", "Pat Sample", ChatTarget(chat = wa.description)),
            chatHeadAction(oneToOneViaNotify, ChatTarget(chat = wa.description)),
        )

        val group = PageChat(ref = wa.description, person = "person:pat", name = "Weekend Trip", isGroup = true)
        assertEquals(ChatHeadAction.OpenChatInfo, chatHeadAction(group, ChatTarget(chat = wa.description)))

        val unknown = PageChat(ref = wa.description, person = null, name = "Unknown Sender", isGroup = false)
        assertEquals(ChatHeadAction.OpenChatInfo, chatHeadAction(unknown, ChatTarget(chat = wa.description)))

        assertEquals(
            ChatHeadAction.OpenPerson("person:pat", "Pat Sample", ChatTarget(person = "person:pat")),
            chatHeadAction(null, ChatTarget(person = "person:pat"), fallbackName = "Pat Sample"),
        )
        assertEquals(ChatHeadAction.OpenChatInfo, chatHeadAction(null, ChatTarget(chat = wa.description)))
    }

    /** 4. #5377: blank `sms:`/`imessage:` URLs are rejected; valid targets and safe fallbacks stay openable. */
    @Test fun chatOpenRejectsBlankMessageRecipientsAndKeepsSafeFallbacks() {
        val blank = listOf(
            "sms:",
            "sms://",
            "sms:/open?addresses=+5550001,pat@example.test",
            "sms://open?addresses=+5550001",
            "sms:?body=hello",
            "imessage:",
            "imessage://",
        )
        for (raw in blank) {
            val open = ChatOpen("Open in iMessage", raw)
            assertTrue("Expected blank recipient for $raw", ChatOpen.isBlankMessageRecipient(raw))
            assertNull("Expected null safeUrl for $raw", open.safeUrl)
            assertNull("Expected null openableUrl for $raw", open.openableUrl)
        }

        val withFallback = ChatOpen("Open iMessage", "sms:/open?addresses=+5550001,pat@example.test", fallback = "messages://")
        assertNull(withFallback.safeUrl)
        assertEquals("messages://", withFallback.safeFallback)
        assertEquals("messages://", withFallback.openableUrl)

        assertEquals("sms:+5550001", ChatOpen("Open in iMessage", "sms:+5550001").openableUrl)
        assertEquals("sms:pat@example.test", ChatOpen("Open in iMessage", "sms:pat@example.test").openableUrl)
        assertEquals("messages://", ChatOpen("Open iMessage", "messages://").openableUrl)
        assertEquals("whatsapp://send?phone=5550001", ChatOpen("Open in WhatsApp", "whatsapp://send?phone=5550001").openableUrl)
    }

    /** 5. #5134: `msg:` deep links route to `ChatPage(..., around = ref)` and reject malformed ids. */
    @Test fun pageOfRoutesMessageRefsToChatPageAroundMessage() {
        val waRef = "msg:whatsapp|whatsapp:${wa.key}/42"
        assertEquals(
            ChatPage(ChatTarget(chat = wa.description), name = null, around = waRef),
            pageOf(waRef),
        )

        val imessageRef = "msg:imessage|imessage:guid-99"
        assertEquals(
            ChatPage(ChatTarget(), name = null, around = imessageRef),
            pageOf(imessageRef),
        )

        assertEquals(EvidencePage("msg:imessage|"), pageOf("msg:imessage|"))
        assertEquals(EvidencePage("msg:|guid-99"), pageOf("msg:|guid-99"))
        assertEquals(EvidencePage("chat:imessage|"), pageOf("chat:imessage|"))
        assertEquals(EvidencePage("chat:|+5550001"), pageOf("chat:|+5550001"))
    }
}
