package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionProof
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.PushLevel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneOffset

private class FakeChatNotices : ChatNotices {
    data class ResultPost(
        val pushId: String,
        val chatRef: String,
        val title: String,
        val body: String,
        val isActive: Boolean,
        val unmuteTap: ChatNoticeTap?,
    )

    val posted = mutableListOf<ChatNotificationPayload>()
    val sending = mutableListOf<Pair<String, String>>()
    val appended = mutableListOf<Pair<String, String>>()
    val results = mutableMapOf<String, ResultPost>()
    val refused = mutableListOf<Pair<String, String>>()
    val active = mutableSetOf<String>()

    override fun post(payload: ChatNotificationPayload, level: PushLevel, silent: Boolean) {
        posted += payload
        active += payload.pushId
    }

    override fun postStandIn(pushId: String, level: PushLevel) {
        active += pushId
    }

    override fun showSending(pushId: String, chatRef: String, replyText: String) {
        sending += pushId to replyText
    }

    override fun appendSentReply(pushId: String, replyText: String) {
        appended += pushId to replyText
    }

    override fun postResult(
        pushId: String,
        chatRef: String,
        title: String,
        body: String,
        isActive: Boolean,
        unmuteTap: ChatNoticeTap?,
    ) {
        results[pushId] = ResultPost(pushId, chatRef, title, body, isActive, unmuteTap)
    }

    override fun postRefused(pushId: String, title: String, body: String) {
        refused += title to body
    }

    override fun remove(pushIds: Set<String>) {
        active -= pushIds
    }

    override fun removeResult(pushId: String) {
        results.remove(pushId)
    }

    override fun clear() {
        active.clear()
        results.clear()
    }
}

class ChatNotificationTest {
    private fun msg(
        kind: String = "text",
        text: String = "",
        senderName: String = "Ben",
        fromMe: Boolean = false,
        mediaLabel: String? = null,
        translatedText: String? = null,
        voiceDurationMs: Long? = null,
        call: ChatNotificationCall? = null,
        unavailable: ChatMessage.Unavailable? = null,
    ) = ChatNotificationMessage(
        at = "2026-12-28T10:00:00Z",
        call = call,
        fromMe = fromMe,
        id = "msg:whatsapp|1",
        kind = kind,
        mediaLabel = mediaLabel,
        senderName = senderName,
        text = text,
        translatedText = translatedText,
        unavailable = unavailable,
        voiceDurationMs = voiceDurationMs,
    )

    private fun payload(
        isGroup: Boolean = false,
        messages: List<ChatNotificationMessage> = emptyList(),
        reaction: ChatNotificationReaction? = null,
        unreadNewCount: Int = 1,
    ) = ChatNotificationPayload(
        canSend = true,
        chatRef = "chat:whatsapp|c1",
        isGroup = isGroup,
        messages = messages,
        name = if (isGroup) "Weekend" else "Nora",
        networkLabel = "WhatsApp",
        pushId = "0123456789abcdef",
        reaction = reaction,
        source = "whatsapp",
        unreadNewCount = unreadNewCount,
    )

    @Test fun `section 2 formats text, media, voice, sticker, file, link, call, unavailable, reaction and translation`() {
        assertEquals("Nora on WhatsApp", ChatNotificationCopy.title(payload()))
        assertEquals("Weekend on WhatsApp", ChatNotificationCopy.title(payload(isGroup = true, unreadNewCount = 3)))
        assertEquals("WhatsApp", ChatNotificationCopy.title(payload().copy(name = " ")))
        assertEquals("Nora", ChatNotificationCopy.title(payload().copy(networkLabel = "")))

        assertEquals("See you at 8", ChatNotificationCopy.summaryBody(payload(messages = listOf(msg(text = "See you at 8")))))
        assertEquals("Ben: See you at 8", ChatNotificationCopy.summaryBody(payload(isGroup = true, messages = listOf(msg(text = "See you at 8")))))

        assertEquals("Photo", ChatNotificationCopy.summaryBody(payload(messages = listOf(msg(kind = "photo")))))
        assertEquals("Photo: At the beach", ChatNotificationCopy.summaryBody(payload(messages = listOf(msg(kind = "photo", text = "At the beach")))))
        assertEquals("Ben: Photo: At the beach", ChatNotificationCopy.summaryBody(payload(isGroup = true, messages = listOf(msg(kind = "photo", text = "At the beach")))))

        assertEquals(
            "Voice message: I’m running late",
            ChatNotificationCopy.summaryBody(payload(messages = listOf(msg(kind = "voice", text = "I’m running late")))),
        )
        assertEquals(
            "Voice message, 0:24",
            ChatNotificationCopy.summaryBody(payload(messages = listOf(msg(kind = "voice", voiceDurationMs = 24_000L)))),
        )
        assertEquals(
            "Voice message",
            ChatNotificationCopy.summaryBody(payload(messages = listOf(msg(kind = "voice")))),
        )

        assertEquals("😊 Sticker", ChatNotificationCopy.summaryBody(payload(messages = listOf(msg(kind = "sticker", mediaLabel = "😊 Sticker")))))
        assertEquals("File: Contract.pdf", ChatNotificationCopy.summaryBody(payload(messages = listOf(msg(kind = "file", mediaLabel = "File: Contract.pdf")))))
        assertEquals("Link: Page title", ChatNotificationCopy.summaryBody(payload(messages = listOf(msg(kind = "link", text = "https://example.com/article", mediaLabel = "Link: Page title")))))
        assertEquals("Location", ChatNotificationCopy.summaryBody(payload(messages = listOf(msg(kind = "location")))))

        assertEquals("Missed call", ChatNotificationCopy.summaryBody(payload(messages = listOf(msg(kind = "call", call = ChatNotificationCall(missed = true, video = false))))))
        assertEquals("Ben: Missed video call", ChatNotificationCopy.summaryBody(payload(isGroup = true, messages = listOf(msg(kind = "call", call = ChatNotificationCall(missed = true, video = true))))))

        assertEquals(
            "View-once photo",
            ChatNotificationCopy.summaryBody(payload(messages = listOf(msg(unavailable = ChatMessage.Unavailable("photo", "view-once"))))),
        )

        assertEquals(
            "On arrive\nWe are arriving",
            ChatNotificationCopy.summaryBody(payload(messages = listOf(msg(text = "On arrive", translatedText = "We are arriving")))),
        )

        assertEquals(
            "Reacted ❤️ to “See you at 8”",
            ChatNotificationCopy.summaryBody(payload(reaction = ChatNotificationReaction("2026-12-28T10:01:00Z", "❤️", "See you at 8", "Nora"))),
        )
        assertEquals(
            "Ben reacted ❤️ to “See you at 8”",
            ChatNotificationCopy.summaryBody(payload(isGroup = true, reaction = ChatNotificationReaction("2026-12-28T10:01:00Z", "❤️", "See you at 8", "Ben"))),
        )
    }

    @Test fun `the message that just came is told alone, never the ones before it`() {
        val earlier = listOf(msg(text = "Did anyone book the ferry?"), msg(text = "Yes, the 14:30 one"))
        val told = payload(isGroup = true, messages = earlier + msg(text = "Can you call me?"))
        assertEquals("Ben: Can you call me?", ChatNotificationCopy.summaryBody(told))
        val call = msg(kind = "call", call = ChatNotificationCall(missed = false, video = false))
        assertEquals("Ben: Can you call me?", ChatNotificationCopy.summaryBody(told.copy(messages = told.messages + call)))
    }

    @Test fun `reply action sends via typed-card path, appends on Sent, and posts chat-result on failure or MayHaveGone`() = runBlocking {
        val notices = FakeChatNotices()
        val sent = mutableListOf<OwnerComposedMessage>()
        val tap = ChatNoticeTap("p1", ChatNoticeTap.Kind.REPLY, "0123456789abcdef", "chat:whatsapp|c1", "msg:whatsapp|9", "WhatsApp")

        val actionsOk = ChatNoticeActions(
            pairing = { "p1" },
            isLocked = { false },
            notices = notices,
            sendReply = { card ->
                sent += card
                ChatAnswerEnd.Answered(
                    "r1",
                    ActionState.Succeeded(
                        ActionProof.Answered(
                            AnswerResult(
                                ref = "r1",
                                kind = "answered",
                                send = AnswerResult.Send(state = AnswerResult.SendState.SENT),
                            ),
                        ),
                    ),
                )
            },
            markRead = { _, _ -> true },
            setMutedUntil = { _, _ -> true },
            clock = { HisClock(ZoneOffset.UTC, is24Hour = true) },
            pause = {},
        )
        actionsOk.handle(tap, "On my way")
        assertEquals(1, sent.size)
        assertEquals("On my way", sent[0].draft.text)
        assertEquals("whatsapp", sent[0].draft.channel)
        assertEquals("c1", sent[0].draft.to)
        assertEquals(listOf("0123456789abcdef" to "On my way"), notices.sending)
        assertEquals(listOf("0123456789abcdef" to "On my way"), notices.appended)
        assertTrue(notices.results.isEmpty())

        val actionsFailed = ChatNoticeActions(
            pairing = { "p1" },
            isLocked = { false },
            notices = notices,
            sendReply = { ChatAnswerEnd.NotAsked("WhatsApp is signed out.") },
            markRead = { _, _ -> true },
            setMutedUntil = { _, _ -> true },
            clock = { HisClock(ZoneOffset.UTC, is24Hour = true) },
            pause = {},
        )
        notices.active += "0123456789abcdef"
        actionsFailed.handle(tap, "Hello")
        assertFalse("0123456789abcdef" in notices.active)
        val failResult = notices.results["0123456789abcdef"]
        assertNotNull(failResult)
        assertEquals("Not sent", failResult?.title)
        assertTrue(failResult?.body?.contains("You wrote: “Hello”") == true)
        assertTrue(failResult?.isActive == true)

        val actionsUnsure = ChatNoticeActions(
            pairing = { "p1" },
            isLocked = { false },
            notices = notices,
            sendReply = {
                ChatAnswerEnd.Answered(
                    "r2",
                    ActionState.Failed(ActionFailure("Timed out", isRetryAllowed = false, mayHaveHappened = true)),
                )
            },
            markRead = { _, _ -> true },
            setMutedUntil = { _, _ -> true },
            clock = { HisClock(ZoneOffset.UTC, is24Hour = true) },
            pause = {},
        )
        actionsUnsure.handle(tap, "Maybe")
        val unsureResult = notices.results["0123456789abcdef"]
        assertEquals("May have gone", unsureResult?.title)
        assertEquals("It may have gone. WhatsApp didn’t confirm it.", unsureResult?.body)
    }

    @Test fun `mark as read and mute 1h and unmute route cleanly and never wipe chat-result on remove`() = runBlocking {
        val notices = FakeChatNotices()
        notices.active += "0123456789abcdef"
        var readCalled: Pair<ChatRef, MessageRef?>? = null
        val mutedCalls = mutableListOf<Pair<String, String?>>()
        val fixedNow = Instant.parse("2026-12-28T14:00:00Z")
        val actions = ChatNoticeActions(
            pairing = { "p1" },
            isLocked = { false },
            notices = notices,
            sendReply = { ChatAnswerEnd.OutOfReach },
            markRead = { chat, msg -> readCalled = chat to msg; true },
            setMutedUntil = { chat, until -> mutedCalls += chat to until; true },
            clock = { HisClock(ZoneOffset.UTC, is24Hour = true) },
            now = { fixedNow },
            pause = {},
        )

        actions.handle(ChatNoticeTap("p1", ChatNoticeTap.Kind.MARK_READ, "0123456789abcdef", "chat:whatsapp|c1", "msg:whatsapp|9"))
        assertEquals(ChatRef("whatsapp", "c1"), readCalled?.first)
        assertEquals(MessageRef("whatsapp", "9"), readCalled?.second)
        assertFalse("0123456789abcdef" in notices.active)

        notices.active += "0123456789abcdef"
        actions.handle(ChatNoticeTap("p1", ChatNoticeTap.Kind.MUTE_1H, "0123456789abcdef", "chat:whatsapp|c1"))
        assertEquals(listOf("chat:whatsapp|c1" to "2026-12-28T15:00:00Z"), mutedCalls)
        val muteNotice = notices.results["0123456789abcdef"]
        assertNotNull(muteNotice)
        assertEquals("Muted until 15:00", muteNotice?.title)
        assertFalse(muteNotice?.isActive == true)
        assertEquals(ChatNoticeTap.Kind.UNMUTE, muteNotice?.unmuteTap?.kind)

        // Removing chat notification never wipes chat-result notice!
        notices.remove(setOf("0123456789abcdef"))
        assertNotNull(notices.results["0123456789abcdef"])

        actions.handle(muteNotice!!.unmuteTap!!)
        assertEquals("chat:whatsapp|c1" to null, mutedCalls.last())
        assertNull(notices.results["0123456789abcdef"])
    }

    /** Regression case `android-chat-notification-old-pairing-silent`: a button whose pairing changed said nothing, and a typed reply was lost. */
    private class Repaired(var pairing: String? = "p1", var isLocked: Boolean = false) {
        val notices = FakeChatNotices()
        var calls = 0
        var whileLocked: () -> Unit = {}
        var ending: () -> ChatAnswerEnd = { ChatAnswerEnd.OutOfReach }
        var marks: () -> Boolean = { true }
        private val actions = ChatNoticeActions(
            pairing = { pairing },
            isLocked = { isLocked },
            notices = notices,
            sendReply = { calls += 1; ending() },
            markRead = { _, _ -> calls += 1; marks() },
            setMutedUntil = { _, _ -> calls += 1; marks() },
            clock = { HisClock(ZoneOffset.UTC, is24Hour = true) },
            pause = { whileLocked() },
        )

        fun tap(kind: ChatNoticeTap.Kind, typed: String? = null) = runBlocking {
            actions.handle(ChatNoticeTap("p1", kind, "0123456789abcdef", "chat:whatsapp|c1", "msg:whatsapp|9", "WhatsApp"), typed)
        }
    }

    private val pairedAgain = "Life was paired again since this message came. Open its chat in Life to try again."

    @Test fun `a reply whose pairing changed before the tap is not sent and gives his words back`() {
        val phone = Repaired(pairing = "p2")
        phone.tap(ChatNoticeTap.Kind.REPLY, " On my way ")
        assertEquals(listOf("Not sent" to "$pairedAgain\nYou wrote: “On my way”"), phone.notices.refused)
        phone.tap(ChatNoticeTap.Kind.REPLY, " ")
        assertEquals(1, phone.notices.refused.size)
        assertEquals(0, phone.calls)
        assertTrue(phone.notices.results.isEmpty() && phone.notices.sending.isEmpty())
    }

    @Test fun `a reply whose pairing changes while the phone unlocks, or never unlocks, is not sent either`() {
        for (staysLocked in listOf(false, true)) {
            val phone = Repaired(isLocked = true)
            phone.whileLocked = {
                phone.pairing = "p2"
                phone.isLocked = staysLocked
            }
            phone.tap(ChatNoticeTap.Kind.REPLY, "On my way")
            assertEquals(listOf("Not sent" to "$pairedAgain\nYou wrote: “On my way”"), phone.notices.refused)
            assertEquals(0, phone.calls)
            assertTrue(phone.notices.results.isEmpty())
        }
    }

    @Test fun `a locked phone with the same pairing still asks to be unlocked and sends nothing`() {
        val phone = Repaired(isLocked = true)
        phone.tap(ChatNoticeTap.Kind.REPLY, "On my way")
        assertEquals("Unlock required", phone.notices.results["0123456789abcdef"]?.title)
        assertEquals(0, phone.calls)
        assertTrue(phone.notices.refused.isEmpty())
    }

    @Test fun `a missing pairing is not called a new one`() {
        val phone = Repaired(pairing = null)
        phone.tap(ChatNoticeTap.Kind.REPLY, "On my way")
        val (title, body) = phone.notices.refused.single()
        assertEquals("Not sent", title)
        assertFalse(body.contains("paired again"))
        assertTrue(body.endsWith("You wrote: “On my way”"))
    }

    @Test fun `a pairing that changes during the send says not sent only when that is proven`() {
        fun failed(mayHaveHappened: Boolean) =
            ChatAnswerEnd.Answered("r1", ActionState.Failed(ActionFailure("Made up", isRetryAllowed = false, mayHaveHappened = mayHaveHappened)))
        val sent = AnswerResult(ref = "r1", kind = "answered", send = AnswerResult.Send(state = AnswerResult.SendState.SENT))
        val cases = listOf(
            ChatAnswerEnd.OutOfReach to "Not sent",
            ChatAnswerEnd.NotAsked("Made up") to "Not sent",
            failed(mayHaveHappened = false) to "Not sent",
            failed(mayHaveHappened = true) to "May have gone",
            // What `Answers` returns when another pairing begins under a running send.
            ChatAnswerEnd.Answered("r1", ActionState.Idle) to "May have gone",
            ChatAnswerEnd.Answered("r1", ActionState.Succeeded(ActionProof.Answered(sent))) to null,
        )
        for ((end, title) in cases) {
            val phone = Repaired()
            phone.ending = { phone.pairing = "p2"; end }
            phone.tap(ChatNoticeTap.Kind.REPLY, "On my way")
            assertEquals("$end", title, phone.notices.refused.singleOrNull()?.first)
            phone.notices.refused.forEach { (_, body) ->
                assertTrue(body.endsWith("You wrote: “On my way”"))
                assertFalse(body.contains("WhatsApp"))
            }
            assertEquals(1, phone.calls)
            assertTrue(phone.notices.results.isEmpty() && phone.notices.appended.isEmpty())
        }
    }

    @Test fun `under the same pairing a send with no proof either way may have gone`() {
        val phone = Repaired()
        phone.ending = { ChatAnswerEnd.Answered("r1", ActionState.Idle) }
        phone.tap(ChatNoticeTap.Kind.REPLY, "On my way")
        assertEquals("May have gone", phone.notices.results["0123456789abcdef"]?.title)
    }

    @Test fun `mute and unmute say they changed nothing, and mark as read loses nothing`() {
        val before = Repaired(pairing = "p2")
        ChatNoticeTap.Kind.entries.forEach { before.tap(it) }
        assertEquals(listOf("Couldn’t mute" to pairedAgain, "Couldn’t unmute" to pairedAgain), before.notices.refused)
        assertEquals(0, before.calls)

        for (kind in listOf(ChatNoticeTap.Kind.MUTE_1H, ChatNoticeTap.Kind.UNMUTE)) for (worked in listOf(true, false)) {
            val during = Repaired()
            during.marks = { during.pairing = "p2"; worked }
            during.tap(kind)
            assertEquals(if (worked) 0 else 1, during.notices.refused.size)
            assertTrue(during.notices.results.isEmpty())
        }
    }

    @Test fun `chat info notify detail matches section 1_4`() {
        val labels = mapOf("whatsapp" to "WhatsApp", "line" to "LINE")
        assertEquals("Messages and drafts", chatNotifyDetail(listOf("whatsapp"), labels, mapOf("whatsapp" to true)))
        assertEquals("Drafts only. WhatsApp messages are off", chatNotifyDetail(listOf("whatsapp"), labels, mapOf("whatsapp" to false)))
        assertEquals(
            "Messages and drafts. LINE messages are off",
            chatNotifyDetail(listOf("whatsapp", "line"), labels, mapOf("whatsapp" to true, "line" to false)),
        )
    }
}
