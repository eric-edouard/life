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
import java.io.File
import java.nio.file.Files
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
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

/** Pure JVM tests covering M5a: `ChatTakes`, `act_in_chat` 4 outcomes, reactions, unsend, reply, copy, and swipe-to-reply. */
class MessageActionsTest {
    private val wa = ChatRef("whatsapp", "5550001@s.whatsapp.net")
    private val tg = ChatRef("telegram", "5550002")
    private val waMsgRef = MessageRef("whatsapp", "whatsapp:${wa.key}/1")
    private val now = Instant.ofEpochSecond(1_700_000_000L)

    private fun message(
        id: String = waMsgRef.description,
        chat: String = wa.description,
        at: Instant = now.minusSeconds(30),
        fromMe: Boolean = true,
        kind: String = "text",
        text: String = "Hello Pat",
        edited: ChatMessage.Edited? = null,
        deleted: ChatMessage.Deleted? = null,
        hidden: Boolean = false,
        reactions: List<ChatMessage.Reaction> = emptyList(),
        files: List<ChatMessage.File> = emptyList(),
        voice: ChatMessage.Voice? = null,
    ) = ChatMessage(
        id = id,
        chat = chat,
        at = at,
        fromMe = fromMe,
        kind = kind,
        text = text,
        edited = edited,
        deleted = deleted,
        hidden = hidden,
        reactions = reactions,
        files = files,
        voice = voice,
    )

    private fun wireChatList(sendsFromHere: Boolean = true, state: String = "ready"): String {
        val obj = Json.parseToJsonElement(File("../../../fixtures/wire/life/read_chat_list.json").readText()) as JsonObject
        val networks = JsonArray(
            listOf(
                JsonObject(
                    mapOf(
                        "source" to JsonPrimitive("whatsapp"),
                        "label" to JsonPrimitive("WhatsApp"),
                        "state" to JsonPrimitive(state),
                    ),
                ),
            ),
        )
        return JsonObject(
            obj + mapOf(
                "chats" to JsonArray(emptyList()),
                "networkReach" to networks,
                "owner" to JsonObject(mapOf("sendsFromHere" to JsonPrimitive(sendsFromHere))),
            ),
        ).toString()
    }

    @Test fun chatTakesDecodesReactionVariantsAndNullableWindows() {
        val json = LifeAPI.json

        val any = json.decodeFromString<ChatTakes>(
            """{"file":true,"mentions":false,"reaction":true,"reply":true,"typing":true,"readReceipts":true,"edit":{"maxAgeS":900,"maxCount":5},"unsend":{"maxAgeS":120}}""",
        )
        assertEquals(ChatTakes.Reactions.Any, any.reaction)
        assertTrue(any.file)
        assertTrue(any.reply)
        assertTrue(any.typing)
        assertTrue(any.readReceipts)
        assertEquals(ChatTakes.Window(maxAgeS = 900, maxCount = 5), any.edit)
        assertEquals(ChatTakes.Window(maxAgeS = 120, maxCount = null), any.unsend)

        val none = json.decodeFromString<ChatTakes>(
            """{"reaction":false,"edit":false,"unsend":null}""",
        )
        assertEquals(ChatTakes.Reactions.None, none.reaction)
        assertNull(none.edit)
        assertNull(none.unsend)

        val only = json.decodeFromString<ChatTakes>(
            """{"reaction":["👍","❤️"],"edit":true,"unsend":false}""",
        )
        assertEquals(ChatTakes.Reactions.Only(listOf("👍", "❤️")), only.reaction)
        assertEquals(ChatTakes.Window(maxAgeS = null, maxCount = null), only.edit)
        assertNull(only.unsend)
    }

    @Test fun chatTakesWindowIsOpenRespectsBoundariesAndNullLimit() {
        val noLimit = ChatTakes.Window(maxAgeS = null)
        assertTrue(noLimit.isOpen(now.minusSeconds(999_999), now))

        val twoMin = ChatTakes.Window(maxAgeS = 120)
        assertTrue(twoMin.isOpen(now.minusSeconds(120), now))
        assertFalse(twoMin.isOpen(now.minusMillis(120_001), now))
    }

    @Test fun pageChatTakesForReturnsPerMemberTakesOnMergedPage() {
        val waTakes = ChatTakes(reply = true, reaction = ChatTakes.Reactions.Any, unsend = ChatTakes.Window(120))
        val tgTakes = ChatTakes(reply = false, reaction = ChatTakes.Reactions.Only(listOf("👍")), unsend = null)
        val merged = PageChat(
            person = "person:pat",
            name = "Pat Sample",
            takes = ChatTakes(reply = false),
            merged = listOf(
                PageChat.Member(wa.description, ChatRow.Newest(waMsgRef.description, now), takes = waTakes),
                PageChat.Member(tg.description, ChatRow.Newest("msg:telegram|telegram:${tg.key}/1", now), takes = tgTakes),
            ),
        )
        assertEquals(waTakes, merged.takesFor(wa.description))
        assertEquals(tgTakes, merged.takesFor(tg.description))
        assertEquals(ChatTakes(reply = false), merged.takesFor("chat:signal|other"))
    }

    @Test fun editedMessageDecodesVersionsAndApproximateWithDefaults() {
        val full = LifeAPI.json.decodeFromString<ChatMessage.Edited>(
            """{"at":"2026-12-09T09:13:00.000Z","versions":3,"approximate":true}""",
        )
        assertEquals(3, full.versions)
        assertTrue(full.approximate)

        val minimal = LifeAPI.json.decodeFromString<ChatMessage.Edited>(
            """{"at":"2026-12-09T09:13:00.000Z"}""",
        )
        assertEquals(1, minimal.versions)
        assertFalse(minimal.approximate)
    }

    @Test fun chatActAnswerToEndCoversAllFourOutcomesAndFallback() {
        assertEquals(ChatActEnd.Done, ChatActAnswer(done = true).toEnd())
        assertEquals(ChatActEnd.NotDone("Already gone"), ChatActAnswer(skipped = "Already gone").toEnd())
        assertEquals(ChatActEnd.Unsure("Bridge timed out"), ChatActAnswer(unsure = "Bridge timed out").toEnd())
        assertEquals(ChatActEnd.NotDone("Too late"), ChatActAnswer(refused = "Not done: Too late").toEnd())
        assertTrue(ChatActAnswer().toEnd() is ChatActEnd.Unsure)
    }

    @Test fun lifeApiActInChatDecodesOutcomesAndWirePayload() = runBlocking {
        FakeLife().use { life ->
            val seen = mutableListOf<Pair<String, String>>()
            life.answer = { name ->
                seen += name to "called"
                """{"done":true}"""
            }
            val creds = FakeLife.Memory(life.pair())
            val api = LifeAPI(MCPClient(creds), creds.held!!.pairingId)

            assertEquals(ChatActEnd.Done, api.actInChat(ChatAct.unreact("👍", wa, waMsgRef)))
            life.answer = { """{"refused":"Not done: Window closed"}""" }
            assertEquals(ChatActEnd.NotDone("Window closed"), api.actInChat(ChatAct.unsend(wa, waMsgRef)))
            life.answer = { """{"unsure":"No receipt"}""" }
            assertEquals(ChatActEnd.Unsure("No receipt"), api.actInChat(ChatAct.unsend(wa, waMsgRef)))
            life.answer = { """{"skipped":"Not reacted"}""" }
            assertEquals(ChatActEnd.NotDone("Not reacted"), api.actInChat(ChatAct.unreact("👍", wa, waMsgRef)))
            assertTrue(seen.all { it.first == "act_in_chat" })
        }
    }

    @Test fun quickReactionsHandlesNoneOnlyAndAnyWhileKeepingMine() {
        assertNull(QuickReactions.of(null, mine = null))
        assertNull(QuickReactions.of(ChatTakes.Reactions.None, mine = "👍"))
        assertNull(QuickReactions.of(ChatTakes.Reactions.Only(emptyList()), mine = null))

        val only = QuickReactions.of(ChatTakes.Reactions.Only(listOf("👍", "❤️", "👍")), mine = "🔥")!!
        assertEquals(listOf("👍", "❤️", "🔥"), only.keys)
        assertFalse(only.hasMore)

        val any = QuickReactions.of(ChatTakes.Reactions.Any, mine = "🎉", mostUsed = listOf("🔥", "👍"))!!
        assertEquals(6, any.keys.size)
        assertTrue(any.hasMore)
        assertEquals("🔥", any.keys.first())
        assertTrue("🎉" in any.keys)
    }

    @Test fun reactionTapUnreactsMineAndCreatesTypedCardForOthers() {
        val unreact = reactionTap("❤️", mine = "❤️", wa, waMsgRef)
        assertTrue(unreact is ReactionTap.Unreact)
        val act = (unreact as ReactionTap.Unreact).act
        assertEquals(ChatAct.Act.UNREACT, act.act)
        assertEquals("❤️", act.key)

        val react = reactionTap("👍", mine = "❤️", wa, waMsgRef)
        assertTrue(react is ReactionTap.React)
        val card = (react as ReactionTap.React).card
        assertEquals("👍", card.draft.reaction)
    }

    @Test fun canRunChatActRequiresFullPairingAndReach() {
        assertTrue(canRunChatAct(sendsFromHere = true, isLifeOutOfReach = false))
        assertFalse(canRunChatAct(sendsFromHere = false, isLifeOutOfReach = false))
        assertFalse(canRunChatAct(sendsFromHere = null, isLifeOutOfReach = false))
        assertFalse(canRunChatAct(sendsFromHere = true, isLifeOutOfReach = true))
    }

    @Test fun messageActsRespectsKindsTakesHiddenAndUnsureUnsend() {
        val takes = ChatTakes(reply = true, unsend = ChatTakes.Window(maxAgeS = 120))
        val mine = message(fromMe = true, at = now.minusSeconds(30))
        val acts = messageActs(mine, takes, now, canAct = true, isUnsureUnsend = false)
        assertEquals(
            listOf(MessageAct.Reply, MessageAct.Unsend(120), MessageAct.Forward, MessageAct.CopyWords, MessageAct.Hide(toHidden = true)),
            acts,
        )

        // Unsure unsend NEVER offers Unsend again as if it failed.
        val afterUnsure = messageActs(mine, takes, now, canAct = true, isUnsureUnsend = true)
        assertFalse(afterUnsure.any { it is MessageAct.Unsend })

        // Past window or other sender omits Unsend.
        val expired = messageActs(mine.copy(at = now.minusSeconds(200)), takes, now, canAct = true)
        assertFalse(expired.any { it is MessageAct.Unsend })
        val theirs = messageActs(mine.copy(fromMe = false), takes, now, canAct = true)
        assertFalse(theirs.any { it is MessageAct.Unsend })

        // Offline / typed-code pairing keeps local actions only.
        assertEquals(
            listOf(MessageAct.CopyWords, MessageAct.Hide(toHidden = true)),
            messageActs(mine, takes, now, canAct = false),
        )

        // Hidden shows only Show-in-Life-again.
        assertEquals(listOf(MessageAct.Hide(toHidden = false)), messageActs(mine.copy(hidden = true), takes, now, canAct = true))

        // Call, system, and deleted messages have no actions.
        assertTrue(messageActs(mine.copy(kind = "call"), takes, now, canAct = true).isEmpty())
        assertTrue(messageActs(mine.copy(kind = "system"), takes, now, canAct = true).isEmpty())
        assertTrue(messageActs(mine.copy(deleted = ChatMessage.Deleted(now)), takes, now, canAct = true).isEmpty())
    }

    @Test fun canEditMessageChecksWindowCountOwnershipWordsAndFiles() {
        val takes = ChatTakes(edit = ChatTakes.Window(maxAgeS = 900, maxCount = 2))
        val base = message(fromMe = true, text = "Draft", at = now.minusSeconds(60))
        assertTrue(canEditMessage(base, takes, now))
        assertTrue(canEditMessage(base.copy(edited = ChatMessage.Edited(now, versions = 2)), takes, now))
        assertFalse("maxCount=2 means 2 edits used (versions=3) closes editing", canEditMessage(base.copy(edited = ChatMessage.Edited(now, versions = 3)), takes, now))
        assertFalse(canEditMessage(base.copy(at = now.minusSeconds(901)), takes, now))
        assertFalse(canEditMessage(base.copy(fromMe = false), takes, now))
        assertFalse(canEditMessage(base.copy(text = "   "), takes, now))
        assertFalse(canEditMessage(base.copy(files = listOf(ChatMessage.File(kind = "photo", token = "tok_1"))), takes, now))
        assertFalse(canEditMessage(base.copy(hidden = true), takes, now))
        assertFalse(canEditMessage(base, takes = ChatTakes(edit = null), now))
    }

    @Test fun unsendConfirmTextNamesTimeLimitCleanly() {
        assertEquals("Remove this message for everyone in the chat?", unsendConfirmText(null))
        assertEquals("You can unsend within 90 seconds of sending. Remove for everyone?", unsendConfirmText(90))
        assertEquals("You can unsend within 2 minutes of sending. Remove for everyone?", unsendConfirmText(120))
        assertEquals("You can unsend within 1 hour of sending. Remove for everyone?", unsendConfirmText(3600))
        assertEquals("You can unsend within 2 hours of sending. Remove for everyone?", unsendConfirmText(7200))
        assertEquals("You can unsend within 1 day of sending. Remove for everyone?", unsendConfirmText(86_400))
        assertEquals("You can unsend within 2 days of sending. Remove for everyone?", unsendConfirmText(172_800))
    }

    @Test fun copyableTextAndPhotoHandleVoiceDeletedAndMissingTokens() {
        val voice = message(text = "", voice = ChatMessage.Voice(ChatMessage.Voice.State.READY, transcript = "On my way"))
        assertEquals("On my way", voice.copyableText())
        assertNull(voice.copy(deleted = ChatMessage.Deleted(now)).copyableText())
        assertNull(message(text = "   ").copyableText())

        val photo = ChatMessage.File(kind = "photo", token = "tok_photo", present = true)
        assertEquals(photo, message(files = listOf(photo)).copyablePhoto())
        assertNull(message(files = listOf(photo.copy(present = false))).copyablePhoto())
        assertNull(message(files = listOf(photo.copy(token = null))).copyablePhoto())
        assertNull(message(files = listOf(photo.copy(kind = "document"))).copyablePhoto())
        assertNull(message(files = listOf(photo), deleted = ChatMessage.Deleted(now)).copyablePhoto())
    }

    @Test fun swipeReplyAndMyReactionKey() {
        assertFalse(isSwipeReplyTriggered(55f, 56f, canReply = true))
        assertTrue(isSwipeReplyTriggered(56f, 56f, canReply = true))
        assertFalse(isSwipeReplyTriggered(100f, 56f, canReply = false))

        // iOS SwipeToReply parity: right-to-left drag only, 60dp arm threshold, 12dp rubber-band cap when non-replyable, 1.3x clamp when replyable.
        assertEquals(60f, SWIPE_REPLY_ARMS_DP, 0.001f)
        assertEquals(12f, SWIPE_REPLY_GIVES_DP, 0.001f)
        assertEquals(0f, swipeReplyDrag(0f, +60f), 0.001f)
        assertEquals(60f, swipeReplyDrag(0f, -60f), 0.001f)
        assertEquals(25f, swipeReplyDrag(60f, +35f), 0.001f)
        assertEquals(0f, swipeReplyDrag(25f, +40f), 0.001f)
        assertEquals(0f, swipeReplyPull(-10f, 60f, 12f, canReply = true), 0.001f)
        assertEquals(45f, swipeReplyPull(45f, 60f, 12f, canReply = true), 0.001f)
        assertEquals(78f, swipeReplyPull(200f, 60f, 12f, canReply = true), 0.001f)
        assertEquals(-45f, swipeReplyTranslationX(45f), 0.001f)
        assertEquals(0f, swipeReplyTranslationX(0f), 0.001f)

        val rubberSmall = swipeReplyPull(12f, 60f, 12f, canReply = false)
        val rubberLarge = swipeReplyPull(400f, 60f, 12f, canReply = false)
        assertTrue("rubber band gives gently", rubberSmall in 0.1f..12f)
        assertTrue("rubber band increases monotonically", rubberLarge > rubberSmall)
        assertTrue("rubber band never exceeds limit", rubberLarge < 12f)

        assertEquals(0f, swipeReplyProgress(0f, 60f), 0.001f)
        assertEquals(0.5f, swipeReplyProgress(30f, 60f), 0.001f)
        assertEquals(1f, swipeReplyProgress(78f, 60f), 0.001f)
        assertEquals(0.5f, swipeReplyBadgeScale(0f, isArmed = false), 0.001f)
        assertEquals(0.675f, swipeReplyBadgeScale(0.5f, isArmed = false), 0.001f)
        assertEquals(0.85f, swipeReplyBadgeScale(1f, isArmed = false), 0.001f)
        assertEquals(1f, swipeReplyBadgeScale(1f, isArmed = true), 0.001f)
        // Icon glides from +12px (tucked behind trailing edge) to -30px (12px next to bubble) when armed.
        assertEquals(12f, swipeReplyBadgeOffsetX(0f, 60f, 12f, 18f, 12f), 0.001f)
        assertEquals(6f, swipeReplyBadgeOffsetX(30f, 60f, 12f, 18f, 12f), 0.001f)
        assertEquals(-30f, swipeReplyBadgeOffsetX(60f, 60f, 12f, 18f, 12f), 0.001f)

        assertFalse(swipeReplyHapticFires(wasArmed = false, isArmed = false))
        assertTrue(swipeReplyHapticFires(wasArmed = false, isArmed = true))
        assertFalse(swipeReplyHapticFires(wasArmed = true, isArmed = true))
        assertFalse(swipeReplyHapticFires(wasArmed = true, isArmed = false))

        assertTrue(swipeReplyTriggersOnRelease(60f, 60f, canReply = true, cancelled = false))
        assertFalse(swipeReplyTriggersOnRelease(59.9f, 60f, canReply = true, cancelled = false))
        assertFalse(swipeReplyTriggersOnRelease(70f, 60f, canReply = true, cancelled = true))
        assertFalse(swipeReplyTriggersOnRelease(70f, 60f, canReply = false, cancelled = false))

        val msg = message(
            reactions = listOf(
                ChatMessage.Reaction("👍", count = 1, mine = false, names = listOf("Pat Sample")),
                ChatMessage.Reaction("❤️", count = 2, mine = true, names = listOf("You", "Pat Sample")),
            ),
        )
        assertEquals("❤️", msg.myReactionKey())
        assertNull(message().myReactionKey())
    }

    @Test fun chatsReactBypassesQueueAndUnsendSticksWhenUnsure() = runBlocking {
        FakeLife().use { life ->
            val calls = mutableListOf<String>()
            var actReply = """{"unsure":"Timeout waiting for bridge"}"""
            life.answer = { name ->
                calls += name
                when (name) {
                    "read_chat_list" -> wireChatList(sendsFromHere = true, state = "ready")
                    "act_in_chat" -> actReply
                    else -> """{"done":true}"""
                }
            }
            val directCards = mutableListOf<OwnerComposedMessage>()
            val door = object : ChatSendDoor {
                override suspend fun askAndSend(
                    card: OwnerComposedMessage,
                    isReachable: () -> Boolean,
                    sameSecond: () -> List<String>,
                    asked: (ref: String, cardVersion: String) -> Unit,
                ): ChatAnswerEnd {
                    directCards += card
                    assertTrue(isReachable())
                    return ChatAnswerEnd.Answered("dec_1", ActionState.Succeeded(ActionProof.Recorded))
                }

                override suspend fun answerCard(ref: String, cardVersion: String, isReachable: () -> Boolean): ChatAnswerEnd =
                    ChatAnswerEnd.OutOfReach
            }
            val creds = FakeLife.Memory(life.pair())
            val client = MCPClient(creds)
            val chats = Chats(api = { creds.held?.let { LifeAPI(client, it.pairingId) } }, sendDoor = door) { true }
            chats.list.refresh()

            // React goes straight through sendDoor (never queued behind ChatSends).
            val reactEnd = chats.react(wa, waMsgRef, "🔥")
            assertTrue(reactEnd is ChatAnswerEnd.Answered)
            assertEquals("🔥", directCards.single().draft.reaction)
            assertTrue(chats.sends(ChatTarget(chat = wa.description)).outgoing.isEmpty())

            // Unsend returning unsure records unsureUnsends and refuses a second act_in_chat call.
            val first = chats.unsend(wa, waMsgRef)
            assertTrue(first is ChatActEnd.Unsure)
            assertTrue(waMsgRef.description in chats.unsureUnsends)
            val callsBeforeSecond = calls.count { it == "act_in_chat" }
            val second = chats.unsend(wa, waMsgRef)
            assertTrue(second is ChatActEnd.Unsure)
            assertEquals(callsBeforeSecond, calls.count { it == "act_in_chat" })

            // ReplyTo preserves draft text and bumps ComposerStore.revision for Compose reactivity.
            val target = ChatTarget(chat = wa.description)
            val pageTarget = target.toPageTarget()!!
            chats.composers[pageTarget] = ComposerStore.Slot<com.ericedouard.life.files.ThreadFile>().withText("Keep this")
            val revBefore = chats.composers.revision
            chats.replyTo(target, message(id = waMsgRef.description))
            assertTrue(chats.composers.revision > revBefore)
            assertEquals("Keep this", chats.composers[pageTarget].text)
            assertEquals(ComposerTarget.Reply(waMsgRef), chats.composers[pageTarget].target)

            // Unreact works when paired with sendsFromHere = true.
            actReply = """{"done":true}"""
            assertEquals(ChatActEnd.Done, chats.unreact(wa, waMsgRef, "🔥"))

            // Pairing change / forget clears unsureUnsends and composer slots.
            chats.forget()
            assertTrue(chats.unsureUnsends.isEmpty())
            assertTrue(chats.composers[pageTarget].isEmpty)
        }
    }

    @Test fun chatsReactAndUnreactBlockedOnTypedCodePairing() = runBlocking {
        FakeLife().use { life ->
            val calls = mutableListOf<String>()
            life.answer = { name ->
                calls += name
                if (name == "read_chat_list") wireChatList(sendsFromHere = false) else """{"done":true}"""
            }
            val creds = FakeLife.Memory(life.pair())
            val client = MCPClient(creds)
            val chats = Chats(api = { creds.held?.let { LifeAPI(client, it.pairingId) } }) { true }
            chats.list.refresh()

            assertEquals(ChatAnswerEnd.OutOfReach, chats.react(wa, waMsgRef, "👍"))
            assertEquals(ChatActEnd.OutOfReach, chats.unreact(wa, waMsgRef, "👍"))
            assertEquals(ChatActEnd.OutOfReach, chats.unsend(wa, waMsgRef))
            assertFalse("act_in_chat" in calls)
        }
    }

    @Test fun readReceiptOverloadMatchesChatTakesGuard() {
        val yesSignals = Receipts(readReceipts = true)
        val noSignals = Receipts(readReceipts = false)
        assertEquals(
            ReadReceipt(wa.description, waMsgRef.description),
            readReceipt(wa.description, waMsgRef.description, yesSignals, ChatTakes(readReceipts = true)),
        )
        assertNull(readReceipt(wa.description, waMsgRef.description, yesSignals, ChatTakes(readReceipts = false)))
        assertNull(readReceipt(wa.description, waMsgRef.description, noSignals, ChatTakes(readReceipts = true)))
        assertNull(readReceipt(wa.description, null, yesSignals, ChatTakes(readReceipts = true)))
    }

    @Test fun wireFixturesDecodeChatTakesForSingleAndMergedPages() = runBlocking {
        FakeLife().use { life ->
            val creds = FakeLife.Memory(life.pair())
            val api = LifeAPI(MCPClient(creds), creds.held!!.pairingId)

            life.answer = { File("../../../fixtures/wire/life/read_messaging_chat_page.json").readText() }
            val single = api.readChatPage(ChatTarget(chat = wa.description))
            assertNotNull(single.chat.takes)
            assertEquals(ChatTakes.Reactions.Any, single.chat.takes?.reaction)
            assertEquals(900, single.chat.takes?.edit?.maxAgeS)
            assertEquals(172_800, single.chat.takes?.unsend?.maxAgeS)

            life.answer = { File("../../../fixtures/wire/life/read_messaging_chat_page_person.json").readText() }
            val person = api.readChatPage(ChatTarget(person = "person:pat"))
            assertTrue(person.chat.merged!!.isNotEmpty())
            assertTrue(person.chat.merged!!.any { it.takes?.reaction == ChatTakes.Reactions.Any })
        }
    }

    @Test fun copiedPhotosUseUniqueNamesAndAreClearedOnUnpair() {
        val cacheDir = Files.createTempDirectory("copied-photos-test").toFile()
        try {
            val first = copiedPhotoFile(cacheDir, "image/jpeg").apply { writeText("one") }
            val second = copiedPhotoFile(cacheDir, "image/png").apply { writeText("two") }
            assertTrue(first.exists() && second.exists())
            assertTrue(first.name != second.name)
            assertTrue(first.name.endsWith(".jpg"))
            assertTrue(second.name.endsWith(".png"))

            clearCopiedPhotos(cacheDir)
            assertFalse(first.exists())
            assertFalse(second.exists())
            assertFalse(File(cacheDir, COPIED_PHOTOS_DIR).exists())
        } finally {
            cacheDir.deleteRecursively()
        }
    }

    @Test fun crossNetworkReplyResetsWrongSeenUpToCursor() {
        val chats = Chats(api = { null }) { true }
        val target = ChatTarget(person = "person:pat")
        val pageTarget = target.toPageTarget()!!
        val tgMsgRef = MessageRef("telegram", "telegram:${tg.key}/5")

        // Draft began on WhatsApp with WhatsApp's cursor.
        chats.composers[pageTarget] = ComposerStore.Slot<com.ericedouard.life.files.ThreadFile>(
            bubbles = listOf(ComposerBubble("Keep text")),
            seenUpTo = waMsgRef,
        )

        // Replying on Telegram clears WhatsApp's mismatched cursor (no Telegram page loaded yet).
        chats.replyTo(target, message(id = tgMsgRef.description, chat = tg.description))
        assertEquals("Keep text", chats.composers[pageTarget].text)
        assertEquals(ComposerTarget.Reply(tgMsgRef), chats.composers[pageTarget].target)
        assertNull(chats.composers[pageTarget].seenUpTo)

        // Replying on the same WhatsApp chat keeps WhatsApp's cursor.
        chats.composers[pageTarget] = chats.composers[pageTarget].copy(seenUpTo = waMsgRef)
        chats.replyTo(target, message(id = "msg:whatsapp|whatsapp:${wa.key}/2", chat = wa.description))
        assertEquals(waMsgRef, chats.composers[pageTarget].seenUpTo)
    }

    @Test fun unsureUnsendsPersistAcrossRestartAndClearOnPairingChange() = runBlocking {
        val dir = Files.createTempDirectory("unsure-unsends-test").toFile()
        val storeFile = File(dir, "unsure-unsends.json")
        try {
            FakeLife().use { life ->
                val actCalls = AtomicInteger(0)
                life.answer = { name ->
                    when (name) {
                        "read_chat_list" -> wireChatList(sendsFromHere = true, state = "ready")
                        "act_in_chat" -> {
                            actCalls.incrementAndGet()
                            """{"unsure":"Timeout waiting for bridge"}"""
                        }
                        else -> """{"done":true}"""
                    }
                }
                val creds = FakeLife.Memory(life.pair())
                val client = MCPClient(creds)
                val firstChats = Chats(
                    api = { creds.held?.let { LifeAPI(client, it.pairingId) } },
                    unsureUnsendsFile = storeFile,
                ) { true }
                firstChats.list.refresh()
                val first = firstChats.unsend(wa, waMsgRef)
                assertTrue(first is ChatActEnd.Unsure)
                assertTrue(storeFile.exists())
                assertEquals(1, actCalls.get())

                // Simulate app restart with the same pairing: restored unsureUnsends blocks a second act_in_chat.
                val restarted = Chats(
                    api = { creds.held?.let { LifeAPI(client, it.pairingId) } },
                    unsureUnsendsFile = storeFile,
                ) { true }
                restarted.list.refresh()
                assertTrue(waMsgRef.description in restarted.unsureUnsends)
                val afterRestart = restarted.unsend(wa, waMsgRef)
                assertTrue(afterRestart is ChatActEnd.Unsure)
                assertEquals(1, actCalls.get())

                // Different pairing clears persisted state on load.
                val otherPair = Chats(
                    api = { LifeAPI(client, "other-pairing-id") },
                    unsureUnsendsFile = storeFile,
                ) { true }
                assertTrue(otherPair.unsureUnsends.isEmpty())
                assertFalse(storeFile.exists())
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun concurrentUnsendConfirmationsSendOnlyOneActInChat() = runBlocking {
        FakeLife().use { life ->
            val entered = CountDownLatch(1)
            val release = CountDownLatch(1)
            val actCalls = AtomicInteger(0)
            life.answer = { name ->
                when (name) {
                    "read_chat_list" -> wireChatList(sendsFromHere = true, state = "ready")
                    "act_in_chat" -> {
                        actCalls.incrementAndGet()
                        entered.countDown()
                        release.await(5, TimeUnit.SECONDS)
                        """{"done":true}"""
                    }
                    else -> """{"done":true}"""
                }
            }
            val creds = FakeLife.Memory(life.pair())
            val client = MCPClient(creds)
            val chats = Chats(api = { creds.held?.let { LifeAPI(client, it.pairingId) } }) { true }
            chats.list.refresh()

            val firstJob = async(Dispatchers.Default) { chats.unsend(wa, waMsgRef) }
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            val second = chats.unsend(wa, waMsgRef)
            assertTrue("concurrent confirmation must be blocked while first is in flight", second is ChatActEnd.Unsure)
            release.countDown()
            assertEquals(ChatActEnd.Done, firstJob.await())
            assertEquals(1, actCalls.get())
        }
    }

    @Test fun reactionFailureToastSurfacesFailedAndUncertainOutcomes() {
        assertEquals("Reaction needs your computer.", reactionFailureToast(ChatAnswerEnd.OutOfReach))
        assertEquals("Bridge offline", reactionFailureToast(ChatAnswerEnd.NotAsked("Bridge offline")))

        val confirmed = AnswerResult(
            ref = "dec_1",
            kind = "message",
            send = AnswerResult.Send(state = AnswerResult.SendState.SENT),
        )
        assertNull(reactionFailureToast(ChatAnswerEnd.Answered("dec_1", ActionState.Succeeded(ActionProof.Answered(confirmed)))))
        assertEquals(
            "It wasn’t confirmed",
            reactionFailureToast(ChatAnswerEnd.Answered("dec_1", ActionState.Succeeded(ActionProof.Recorded))),
        )

        val failed = ChatAnswerEnd.Answered("dec_2", ActionState.Failed(ActionFailure("Network down", isRetryAllowed = true)))
        assertEquals("Network down", reactionFailureToast(failed))

        val uncertain = ChatAnswerEnd.Answered("dec_3", ActionState.Failed(ActionFailure.of(CallError.TimedOut)))
        assertNotNull(reactionFailureToast(uncertain))
    }
}
