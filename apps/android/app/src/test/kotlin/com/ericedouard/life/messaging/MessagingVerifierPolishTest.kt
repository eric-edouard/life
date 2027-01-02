package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionProof
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.evidence.EvidencePage
import com.ericedouard.life.pageOf
import java.io.File
import java.nio.file.Files
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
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
                "networkReach" to networks,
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

    /** Regression case `forward-claimed-before-it-leaves`: a page opened over the sheet cancels it mid-send; nothing sends it twice. */
    @Test fun aForwardIsClaimedBeforeItLeavesAndOutlivesItsSheet() = runBlocking {
        val dir = Files.createTempDirectory("forward-claims").toFile()
        try {
            val storeFile = File(dir, "unsure-forwards.json")
            FakeLife().use { life ->
                life.answer = { name -> if (name == "read_chat_list") wireChatList() else """{"ok":true}""" }
                var sendCalls = 0
                val left = CompletableDeferred<Unit>()
                val end = CompletableDeferred<ChatAnswerEnd>()
                val door = object : ChatSendDoor {
                    override suspend fun askAndSend(
                        card: OwnerComposedMessage,
                        isReachable: () -> Boolean,
                        sameSecond: () -> List<String>,
                        asked: (ref: String, cardVersion: String) -> Unit,
                    ): ChatAnswerEnd {
                        sendCalls += 1
                        left.complete(Unit)
                        return end.await()
                    }

                    override suspend fun answerCard(ref: String, cardVersion: String, isReachable: () -> Boolean): ChatAnswerEnd =
                        ChatAnswerEnd.OutOfReach
                }
                val creds = FakeLife.Memory(life.pair())
                val client = MCPClient(creds)
                suspend fun opened() = Chats(
                    api = { creds.held?.let { LifeAPI(client, it.pairingId) } },
                    sendDoor = door,
                    unsureForwardsFile = storeFile,
                ) { true }.also { it.list.refresh() }
                val msg = ChatMessage(id = "msg:whatsapp|whatsapp:${wa.key}/7", chat = wa.description, at = now, fromMe = true, text = "See you at 8")
                val why = "May have gone. Check WhatsApp."
                val chats = opened()

                val sheet = launch { chats.forward(msg, into = wa, seen = emptyList()) }
                left.await()
                sheet.cancel()
                // The sheet opened again, and the app killed then relaunched, both mid-send.
                for (again in listOf(chats, opened())) {
                    assertEquals(why, again.unsureForwardReason(msg.id, wa))
                    assertEquals(ChatAnswerEnd.NotAsked(why), again.forward(msg, into = wa, seen = emptyList()))
                    assertNull(again.unsureForwardReason(msg.id, tg))
                }
                assertEquals(1, sendCalls)

                // Its own sheet still shows it sending, never as may have gone.
                val sending = ForwardSendState(newest = emptyList(), isSending = true)
                assertEquals(sending, forwardSendStateFor(sending, why))

                // The send ran to its end though its sheet is gone: it surely went, so it is his to forward again.
                end.complete(ChatAnswerEnd.Answered("dec_1", ActionState.Succeeded(ActionProof.Answered(AnswerResult("dec_1", "answer", send = AnswerResult.Send(AnswerResult.SendState.SENT))))))
                sheet.join()
                assertNull(chats.unsureForwardReason(msg.id, wa))
                assertNull(opened().unsureForwardReason(msg.id, wa))
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    /** A claim that can't be kept sends nothing, and only an end that settles it gives one back. */
    @Test fun aForwardNeedsItsClaimAndOnlyASettledEndGivesItBack() = runBlocking {
        fun failed(failure: ActionFailure) = ChatAnswerEnd.Answered("dec_1", ActionState.Failed(failure))
        assertTrue(ChatAnswerEnd.OutOfReach.isForwardSettled)
        assertTrue(ChatAnswerEnd.NotAsked("Changed").isForwardSettled)
        assertTrue(failed(ActionFailure("Not sent", isRetryAllowed = true)).isForwardSettled)
        // No try left this phone: it is his to send again. One that may have left is not.
        assertTrue(failed(ActionFailure.of(CallError.Unreachable)).isForwardSettled)
        assertTrue(failed(ActionFailure.of(CallError.Unsent("No sign-in."))).isForwardSettled)
        assertFalse(failed(ActionFailure.of(CallError.StreamDropped)).isForwardSettled)
        assertFalse(failed(ActionFailure.of(CallError.Failed("Life answered 502."))).isForwardSettled)
        assertFalse(failed(ActionFailure.of(CallError.TimedOut)).isForwardSettled)
        assertFalse(failed(ActionFailure.noAnswer).isForwardSettled)
        assertFalse(ChatAnswerEnd.Answered("dec_1", ActionState.Idle).isForwardSettled)
        assertFalse(ChatAnswerEnd.Answered("dec_1", ActionState.Succeeded(ActionProof.Recorded)).isForwardSettled)

        val blocker = Files.createTempFile("not-a-folder", "").toFile()
        try {
            FakeLife().use { life ->
                life.answer = { name -> if (name == "read_chat_list") wireChatList() else """{"ok":true}""" }
                val creds = FakeLife.Memory(life.pair())
                val client = MCPClient(creds)
                var sendCalls = 0
                val door = object : ChatSendDoor {
                    override suspend fun askAndSend(
                        card: OwnerComposedMessage,
                        isReachable: () -> Boolean,
                        sameSecond: () -> List<String>,
                        asked: (ref: String, cardVersion: String) -> Unit,
                    ): ChatAnswerEnd = ChatAnswerEnd.OutOfReach.also { sendCalls += 1 }

                    override suspend fun answerCard(ref: String, cardVersion: String, isReachable: () -> Boolean): ChatAnswerEnd =
                        ChatAnswerEnd.OutOfReach
                }
                val chats = Chats(
                    api = { creds.held?.let { LifeAPI(client, it.pairingId) } }, sendDoor = door, unsureForwardsFile = File(blocker, "claims.json"),
                ) { true }
                chats.list.refresh()
                val msg = ChatMessage(id = "msg:whatsapp|whatsapp:${wa.key}/7", chat = wa.description, at = now, fromMe = true, text = "See you at 8")
                assertTrue(chats.forward(msg, into = wa, seen = emptyList()) is ChatAnswerEnd.NotAsked)
                assertEquals(0, sendCalls)
                assertNull(chats.unsureForwardReason(msg.id, wa))
            }
        } finally {
            blocker.delete()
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

    /** #5134 Astra P2 #1 & #2: sequential iMessage `msg:` opens keep separate models and promote composer targets. */
    @Test fun sequentialMessageOnlyOpensStayIsolatedAndPromoteComposerTarget() = runBlocking {
        val msgA = "msg:imessage|imessage:guid-a"
        val msgB = "msg:imessage|imessage:guid-b"
        val chatA = "chat:imessage|+5550001"
        val chatB = "chat:imessage|+5550002"
        fun pageJson(chatRef: String, name: String, msgId: String, text: String) = """
            {
              "chat": {"ref": "$chatRef", "name": "$name", "chats": ["$chatRef"]},
              "messages": [{"id": "$msgId", "chat": "$chatRef", "at": "2026-11-18T10:00:00.000Z", "fromMe": false, "text": "$text"}],
              "earlier": null,
              "later": null,
              "isStart": true,
              "readThrough": {}
            }
        """.trimIndent()

        FakeLife().use { life ->
            life.answer = {
                val body = life.bodies.last()
                when {
                    body.contains(msgA) -> pageJson(chatA, "Pat Sample", msgA, "From Pat")
                    body.contains(msgB) -> pageJson(chatB, "Sam Reader", msgB, "From Sam")
                    else -> """{"error":"unexpected"}"""
                }
            }
            val creds = FakeLife.Memory(life.pair())
            val client = MCPClient(creds)
            var outOfReach = false
            val chats = Chats(api = { creds.held?.let { LifeAPI(client, it.pairingId) } }, isOutOfReach = { outOfReach }) { true }

            val modelA = chats.page(ChatTarget(), around = msgA)
            val modelB = chats.page(ChatTarget(), around = msgB)
            assertNotSame("Distinct msg: links must not share an empty ChatTarget() model", modelA, modelB)
            assertNull(modelA.effectiveTarget.toPageTarget())

            modelA.open(around = msgA)
            modelB.open(around = msgB)

            assertEquals(ChatTarget(chat = chatA), modelA.effectiveTarget)
            assertEquals(ChatTarget(chat = chatB), modelB.effectiveTarget)
            assertEquals(listOf("From Pat"), modelA.messages.map { it.text })
            assertEquals(listOf("From Sam"), modelB.messages.map { it.text })

            // Composer target becomes valid once resolved, and sends() sees the promoted page's messages.
            val targetA = modelA.effectiveTarget.toPageTarget()
            assertEquals(ChatPageTarget.Chat(ChatRef("imessage", "+5550001")), targetA)
            val sendsA = chats.sends(modelA.effectiveTarget)
            assertNotNull(sendsA)

            // Mark failures key on effectiveTarget, never the empty ChatTarget().
            outOfReach = true
            chats.mark(modelA, ChatMark.Pin(true))
            assertNotNull(chats.notSaved(modelA.effectiveTarget))
            assertNull(chats.notSaved(modelB.effectiveTarget))
            assertNull(chats.notSaved(ChatTarget()))
        }
    }

    /** A230 Astra note: forward `MayHaveGone` lock is strictly isolated per pairing. */
    @Test fun forwardMayHaveGoneLockIsIsolatedAcrossPairings() = runBlocking {
        val dir = Files.createTempDirectory("unsure-forwards-pairings").toFile()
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
                        return ChatAnswerEnd.Answered("dec_fwd_p$sendCalls", ActionState.Failed(ActionFailure.of(CallError.TimedOut)))
                    }

                    override suspend fun answerCard(ref: String, cardVersion: String, isReachable: () -> Boolean): ChatAnswerEnd =
                        ChatAnswerEnd.OutOfReach
                }
                val creds = FakeLife.Memory(life.pair())
                val client = MCPClient(creds)
                val chats = Chats(
                    api = { creds.held?.let { LifeAPI(client, it.pairingId) } },
                    sendDoor = door,
                    unsureForwardsFile = storeFile,
                ) { true }
                chats.list.refresh()

                val msg = ChatMessage(
                    id = "msg:whatsapp|whatsapp:${wa.key}/7",
                    chat = wa.description,
                    at = now,
                    fromMe = true,
                    text = "See you at 8",
                )

                // Lock under pairing A.
                chats.forward(msg, into = wa, seen = emptyList())
                assertEquals(1, sendCalls)
                assertEquals("May have gone. Check WhatsApp.", chats.unsureForwardReason(msg.id, wa))

                // Switch to pairing B (distinct pairingId): pairing A's lock must NOT leak.
                creds.held = creds.held!!.copy(pairingId = "pairing-b")
                assertNull(chats.unsureForwardReason(msg.id, wa))
                chats.forward(msg, into = wa, seen = emptyList())
                assertEquals(2, sendCalls)
            }
        } finally {
            dir.deleteRecursively()
        }
    }
}
