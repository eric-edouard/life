package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionProof
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.ChatRow
import com.ericedouard.life.connector.ChatTakes
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.ThreadFile
import java.io.File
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

/** Pure JVM tests covering all 9 M5b rules: edit (`beforeEdit`, `replacesMessage`) and forward (`ForwardSheet`, `ForwardDigest`). */
class ForwardEditTest {
    private val wa = ChatRef("whatsapp", "5550001@s.whatsapp.net")
    private val tg = ChatRef("telegram", "5550002")
    private val waMsg = MessageRef("whatsapp", "whatsapp:${wa.key}/7")
    private val tgMsg = MessageRef("telegram", "telegram:${tg.key}/9")
    private val now = Instant.ofEpochSecond(1_700_000_000L)

    private fun message(
        id: String = waMsg.description,
        chat: String = wa.description,
        at: Instant = now.minusSeconds(30),
        fromMe: Boolean = true,
        senderName: String? = null,
        text: String = "Dinner on Friday?",
        edited: ChatMessage.Edited? = null,
        deleted: ChatMessage.Deleted? = null,
        hidden: Boolean = false,
        kind: String = "text",
        files: List<ChatMessage.File> = emptyList(),
    ) = ChatMessage(
        id = id,
        chat = chat,
        at = at,
        fromMe = fromMe,
        sender = senderName?.let { ChatMessage.Sender(name = it) },
        kind = kind,
        text = text,
        edited = edited,
        deleted = deleted,
        hidden = hidden,
        files = files,
    )

    private fun chatRow(
        name: String,
        ref: String? = wa.description,
        source: String = "whatsapp",
        merged: List<ChatRow.Member>? = null,
    ) = ChatRow(
        ref = ref,
        person = if (ref == null) "person:pat" else null,
        source = source,
        name = name,
        last = ChatRow.Last(id = waMsg.description, at = now, preview = "hi"),
        merged = merged,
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
                "networks" to networks,
                "owner" to JsonObject(mapOf("sendsFromHere" to JsonPrimitive(sendsFromHere))),
            ),
        ).toString()
    }

    /** Rule 1: `messageActs` offers Edit only on own non-empty text messages inside window + maxCount. */
    @Test fun messageActsOffersEditInsideWindowAndCountOnly() {
        val takes = ChatTakes(reply = true, edit = ChatTakes.Window(maxAgeS = 900, maxCount = 2))
        val own = message(fromMe = true, at = now.minusSeconds(60))
        assertTrue(MessageAct.Edit in messageActs(own, takes, now, canAct = true))
        assertTrue(MessageAct.Edit in messageActs(own.copy(edited = ChatMessage.Edited(now, versions = 2)), takes, now, canAct = true))
        assertFalse(MessageAct.Edit in messageActs(own.copy(edited = ChatMessage.Edited(now, versions = 3)), takes, now, canAct = true))
        assertFalse(MessageAct.Edit in messageActs(own.copy(at = now.minusSeconds(901)), takes, now, canAct = true))
        assertFalse(MessageAct.Edit in messageActs(own.copy(fromMe = false), takes, now, canAct = true))
        assertFalse(MessageAct.Edit in messageActs(own.copy(text = "  "), takes, now, canAct = true))
        assertFalse(
            MessageAct.Edit in messageActs(
                own.copy(files = listOf(ChatMessage.File(kind = "photo", token = "cf_abc123", present = true))),
                takes,
                now,
                canAct = true,
            ),
        )
        assertFalse(MessageAct.Edit in messageActs(own, takes, now, canAct = false))
    }

    /** Rules 2 & 3: `Chats.edit` saves first `beforeEdit`, locks own chat, sends `replacesMessage`, and restores on cancel/send. */
    @Test fun chatsEditSavesFirstBeforeEditAndBuildsReplacingCard() {
        val target = ChatTarget(person = "person:pat")
        val pageTarget = target.toPageTarget()!!
        val chats = Chats(api = { null }) { true }
        val prior = ComposerStore.Slot<ThreadFile>(
            bubbles = listOf(ComposerBubble("Draft words")),
            target = ComposerTarget.Reply(waMsg),
        )
        chats.composers[pageTarget] = prior
        val revBefore = chats.composers.revision

        // First Edit keeps `prior` inside `beforeEdit` and fills with message text.
        chats.edit(target, message(id = tgMsg.description, chat = tg.description, text = "Old TG text"))
        assertTrue(chats.composers.revision > revBefore)
        assertEquals("Old TG text", chats.composers[pageTarget].text)
        assertEquals(ComposerTarget.EditMessage(tgMsg, tg), chats.composers[pageTarget].target)

        // Second Edit while editing keeps the ORIGINAL `prior`, never the first edit's words.
        chats.edit(target, message(id = waMsg.description, chat = wa.description, text = "Second edit"))
        assertEquals("Second edit", chats.composers[pageTarget].text)

        // Builds a typed replacing card pointing at the message's own chat (no seenUpTo required).
        val editCard = chats.composers[pageTarget].ownerComposedMessage(
            into = tg,
            isTranslated = false,
            files = emptyList(),
            newest = null,
        )!!
        assertEquals(waMsg.id, editCard.draft.replacesMessage)
        assertEquals(wa.source, editCard.draft.channel)
        assertEquals(wa.key, editCard.draft.to)
        assertFalse(editCard.requiresSeenUpTo)
        assertTrue(ChatComposerRules.canSendCard(editCard))

        // Cancel/clear restores the original draft and reply target.
        chats.composers[pageTarget] = chats.composers[pageTarget].clear()
        assertEquals(prior, chats.composers[pageTarget])
        assertEquals("Draft words", chats.composers[pageTarget].text)
        assertEquals(ComposerTarget.Reply(waMsg), chats.composers[pageTarget].target)
    }

    /** Rule 3 (rejects): edits cannot carry multiple bubbles or files, and a returned edit keeps `EditMessage` target. */
    @Test fun editRejectsFilesOrMultipleBubblesAndReturnsToEditTarget() {
        var slot = ComposerStore.Slot<ThreadFile>().edit(tgMsg, tg, "Updated")
        assertNull(
            slot.ownerComposedMessage(
                into = wa,
                isTranslated = false,
                files = listOf(ThreadFile(id = "up_1", name = "a.jpg", type = "image/jpeg")),
                newest = null,
            ),
        )
        slot = slot.copy(bubbles = listOf(ComposerBubble("One"), ComposerBubble("Two")))
        assertNull(slot.ownerComposedMessage(into = wa, isTranslated = false, files = emptyList(), newest = null))

        val card = OwnerComposedMessage.edit(tgMsg, tg, "Updated", null, listOf(ComposerBubble("Updated")))
        assertEquals(ComposerTarget.EditMessage(tgMsg, tg), card.returned.target)
        assertEquals(listOf("Updated"), card.returned.bubbles.map { it.words })
    }

    /** Rule 4: `messageActs` offers Forward only when words or present files exist and `canAct == true`. */
    @Test fun messageActsOffersForwardOnlyWhenContentIsPresent() {
        val takes = ChatTakes()
        val withText = message(text = "Check this")
        assertTrue(MessageAct.Forward in messageActs(withText, takes, now, canAct = true))
        assertFalse(MessageAct.Forward in messageActs(withText, takes, now, canAct = false))
        assertFalse(MessageAct.Forward in messageActs(withText.copy(hidden = true), takes, now, canAct = true))
        assertFalse(MessageAct.Forward in messageActs(withText.copy(deleted = ChatMessage.Deleted(now)), takes, now, canAct = true))

        val missingFile = ChatMessage.File(kind = "photo", token = "cf_1", present = false)
        assertFalse(MessageAct.Forward in messageActs(withText.copy(files = listOf(missingFile)), takes, now, canAct = true))

        val presentFileOnly = ChatMessage.File(kind = "photo", token = "cf_2", present = true)
        assertTrue(MessageAct.Forward in messageActs(message(text = "", files = listOf(presentFileOnly)), takes, now, canAct = true))
        assertFalse(MessageAct.Forward in messageActs(message(text = ""), takes, now, canAct = true))
    }

    /** Rule 5: `forwardChatChoices` filters by name and picks the newest member chat for merged person rows. */
    @Test fun forwardChatChoicesFiltersAndPicksNewestMergedMember() {
        val merged = chatRow(
            name = "Pat Sample",
            ref = null,
            merged = listOf(
                ChatRow.Member(wa.description, ChatRow.Newest(waMsg.description, now.minusSeconds(60))),
                ChatRow.Member(tg.description, ChatRow.Newest(tgMsg.description, now)),
            ),
        )
        val other = chatRow(name = "Sam Reader", ref = "chat:telegram|5550003", source = "telegram")

        val all = forwardChatChoices(listOf(merged, other), query = "")
        assertEquals(2, all.size)
        assertEquals(tg, all[0].second)
        assertEquals("chat:telegram|5550003", all[1].second.description)

        val filtered = forwardChatChoices(listOf(merged, other), query = "pat")
        assertEquals(listOf("Pat Sample"), filtered.map { it.first.name })
    }

    /** Rules 6 & 7: `newestSecondOf` keeps same floor second and `forwardLastLine` formats loading/empty/sender/file. */
    @Test fun newestSecondAndLastLineFormatting() {
        assertNull(forwardLastLine(null))
        assertEquals("Nothing here yet", forwardLastLine(emptyList()))

        val sec = Instant.ofEpochSecond(1_700_000_100L)
        val newest = message(id = "msg:whatsapp|whatsapp:${wa.key}/3", at = sec.plusMillis(900), fromMe = false, senderName = "Pat Sample", text = "Second")
        val sameSec = message(id = "msg:whatsapp|whatsapp:${wa.key}/2", at = sec.plusMillis(100), fromMe = true, text = "First")
        val older = message(id = "msg:whatsapp|whatsapp:${wa.key}/1", at = sec.minusMillis(1), fromMe = true, text = "Earlier")
        val slice = newestSecondOf(listOf(newest, sameSec, older))
        assertEquals(listOf(newest, sameSec), slice)

        assertEquals("Pat Sample: Second", forwardLastLine(slice))
        assertEquals("You: First", forwardLastLine(listOf(sameSec)))
        val fileOnly = message(text = "", fromMe = true, files = listOf(ChatMessage.File(kind = "photo", token = "cf_1")))
        assertEquals("You: Photo", forwardLastLine(listOf(fileOnly)))
    }

    /** Rule 9 (server byte-for-byte digest vectors from `forwardDigestOf` / `MessageActsTests.swift:168-174`). */
    @Test fun forwardDigestMatchesServerByteForByteVectors() {
        assertEquals(
            "fd2d66433354b7a3ea85aaa4b238e41de7b2b0bd408e729862335be6d9f822e6",
            ForwardDigest.of(
                text = "Boat \"leaves\" at 7\n/ à bientôt 🙂\u0001",
                files = listOf("photo bytes".toByteArray(Charsets.UTF_8)),
            ),
        )
        assertEquals(
            "055539df4a0b804c58caf46c0cd2941af10d64c1395ddd8e50b5f55d945841e6",
            ForwardDigest.of(text = "\uFFFC ", files = emptyList()),
        )
    }

    /** Rule 8: `Chats.forward` fetches FULL file bytes, sets `seenUpTo` + `sameSecond`, and submits directly. */
    @Test fun chatsForwardFetchesFullBytesComputesDigestAndNamesSameSecond() = runBlocking {
        FakeLife().use { life ->
            val requestedPaths = mutableListOf<String>()
            val photoBytes = "photo bytes".toByteArray(Charsets.UTF_8)
            life.files = { ex ->
                requestedPaths += ex.requestURI.toString()
                ex.responseHeaders.add("Content-Type", "image/jpeg")
                ex.sendResponseHeaders(200, photoBytes.size.toLong())
                ex.responseBody.use { it.write(photoBytes) }
            }
            life.answer = { name ->
                if (name == "read_chat_list") wireChatList(sendsFromHere = true, state = "ready") else """{"ok":true}"""
            }

            val sentCards = mutableListOf<OwnerComposedMessage>()
            val door = object : ChatSendDoor {
                override suspend fun askAndSend(
                    card: OwnerComposedMessage,
                    isReachable: () -> Boolean,
                    sameSecond: () -> List<String>,
                    asked: (ref: String, cardVersion: String) -> Unit,
                ): ChatAnswerEnd {
                    sentCards += card
                    return ChatAnswerEnd.Answered("dec_1", ActionState.Succeeded(ActionProof.Recorded))
                }

                override suspend fun answerCard(ref: String, cardVersion: String, isReachable: () -> Boolean): ChatAnswerEnd =
                    ChatAnswerEnd.OutOfReach
            }
            val creds = FakeLife.Memory(life.pair())
            val client = MCPClient(creds)
            val chats = Chats(api = { creds.held?.let { LifeAPI(client, it.pairingId) } }, sendDoor = door) { true }
            chats.list.refresh()

            val msg = message(
                text = "Boat \"leaves\" at 7\n/ à bientôt 🙂\u0001",
                files = listOf(ChatMessage.File(kind = "photo", token = "cf_photo123", present = true)),
            )
            val sec = Instant.ofEpochSecond(1_700_000_200L)
            val newest = message(id = "msg:whatsapp|whatsapp:${wa.key}/20", at = sec.plusMillis(500), text = "Latest")
            val sibling = message(id = "msg:whatsapp|whatsapp:${wa.key}/19", at = sec.plusMillis(100), text = "Burst")

            val end = chats.forward(msg, into = wa, seen = listOf(newest, sibling))
            assertTrue(end is ChatAnswerEnd.Answered)
            assertEquals(listOf("/chat-files/cf_photo123?form=full"), requestedPaths)
            val card = sentCards.single()
            assertEquals(
                "fd2d66433354b7a3ea85aaa4b238e41de7b2b0bd408e729862335be6d9f822e6",
                card.draft.forwards?.digest,
            )
            assertEquals(msg.id, card.draft.forwards?.message)
            assertEquals(MessageRef.parse(newest.id), card.seenUpTo)
            assertEquals(listOf(sibling.id), card.sameSecond)
            assertNull(card.draft.text)
            assertNull(card.draft.files)
        }
    }

    /** Rules 8 & 9: unreadable file or refusal stops forward cleanly with plain reason (never queued or faked). */
    @Test fun chatsForwardRefusesUnreadableFileAndOfflineReach() = runBlocking {
        FakeLife().use { life ->
            var isOffline = false
            life.files = { ex ->
                ex.sendResponseHeaders(500, -1)
                ex.close()
            }
            life.answer = { name ->
                if (name == "read_chat_list") wireChatList(sendsFromHere = true, state = "ready") else """{"ok":true}"""
            }
            var called = false
            val door = object : ChatSendDoor {
                override suspend fun askAndSend(
                    card: OwnerComposedMessage,
                    isReachable: () -> Boolean,
                    sameSecond: () -> List<String>,
                    asked: (ref: String, cardVersion: String) -> Unit,
                ): ChatAnswerEnd {
                    called = true
                    return ChatAnswerEnd.Answered("dec_2", ActionState.Failed(ActionFailure("Refused: chat moved", isRetryAllowed = true)))
                }

                override suspend fun answerCard(ref: String, cardVersion: String, isReachable: () -> Boolean): ChatAnswerEnd =
                    ChatAnswerEnd.OutOfReach
            }
            val creds = FakeLife.Memory(life.pair())
            val client = MCPClient(creds)
            val chats = Chats(
                api = { creds.held?.let { LifeAPI(client, it.pairingId) } },
                isOutOfReach = { isOffline },
                sendDoor = door,
            ) { true }
            chats.list.refresh()

            // Unreadable file returns NotAsked without calling sendDoor.
            val withFile = message(files = listOf(ChatMessage.File(kind = "photo", token = "cf_missing", present = true)))
            val failed = chats.forward(withFile, into = wa, seen = emptyList())
            assertEquals(ChatAnswerEnd.NotAsked("Couldn’t read the file to forward. Nothing was sent."), failed)
            assertFalse(called)

            // Refusal reason surfaces verbatim via whyNotSent for ForwardSheet to display and re-read.
            val textOnly = message(text = "Forward me")
            val refused = chats.forward(textOnly, into = wa, seen = emptyList())
            assertNotNull(refused.whyNotSent)
            assertEquals("Refused: chat moved", refused.whyNotSent)

            // Out of reach returns OutOfReach without calling sendDoor again.
            isOffline = true
            called = false
            assertEquals(ChatAnswerEnd.OutOfReach, chats.forward(textOnly, into = wa, seen = emptyList()))
            assertFalse(called)
        }
    }

    /** Astra blocker 1: synchronous double-tap fence prevents two same-frame forward callbacks. */
    @Test fun forwardSendStateBlocksSameFrameDoubleTap() {
        val newest = listOf(message(id = "msg:whatsapp|whatsapp:${wa.key}/20", text = "Latest"))
        val initial = ForwardSendState(newest = newest)

        val first = initial.tryBeginSend(isReachable = true)
        assertNotNull(first)
        val (inFlight, seen) = first!!
        assertTrue(inFlight.isSending)
        assertEquals(newest, seen)

        // Second callback in the same frame sees `isSending == true` and refuses.
        assertFalse(inFlight.canSend(isReachable = true))
        assertNull(inFlight.tryBeginSend(isReachable = true))
    }

    /** Astra blocker 2: `MayHaveGone` permanently disables Send and shows check-in-app copy; failed refresh clears stale cursor. */
    @Test fun forwardSendStateLocksMayHaveGoneAndClearsStaleCursorOnFailedRefresh() {
        val newest = listOf(message(id = "msg:whatsapp|whatsapp:${wa.key}/20", text = "Latest"))
        val started = ForwardSendState(newest = newest).tryBeginSend(isReachable = true)!!.first

        // Uncertain outcome: terminal lock, exact copy, no dismiss, no re-read.
        val unsureEnd = ChatAnswerEnd.Answered("dec_9", ActionState.Failed(ActionFailure.of(CallError.TimedOut)))
        val unsureOutcome = started.afterSend(unsureEnd, appName = "WhatsApp")
        assertTrue(unsureOutcome.state.isUnsure)
        assertFalse(unsureOutcome.state.isSending)
        assertFalse(unsureOutcome.shouldDismiss)
        assertFalse(unsureOutcome.shouldReread)
        assertEquals("May have gone. Check WhatsApp.", unsureOutcome.state.refusal)
        assertFalse(unsureOutcome.state.canSend(isReachable = true))
        assertNull(unsureOutcome.state.tryBeginSend(isReachable = true))

        // Refusal clears stale `newest` and triggers refresh; failed refresh keeps Send disabled.
        val refusedEnd = ChatAnswerEnd.Answered("dec_10", ActionState.Failed(ActionFailure("Chat moved", isRetryAllowed = true)))
        val refusedOutcome = started.afterSend(refusedEnd, appName = "WhatsApp")
        assertTrue(refusedOutcome.shouldReread)
        assertNull(refusedOutcome.state.newest)
        assertEquals("Chat moved", refusedOutcome.state.refusal)
        assertFalse(refusedOutcome.state.canSend(isReachable = true))

        val afterFailedRefresh = refusedOutcome.state.afterRefresh(Result.failure(RuntimeException("Offline")))
        assertNull(afterFailedRefresh.newest)
        assertFalse(afterFailedRefresh.canSend(isReachable = true))
        assertEquals("Chat moved", afterFailedRefresh.refusal)

        // Fresh read succeeding re-enables Send with the new cursor.
        val fresh = listOf(message(id = "msg:whatsapp|whatsapp:${wa.key}/21", text = "Newer"))
        val afterFresh = afterFailedRefresh.afterRefresh(Result.success(fresh))
        assertEquals(fresh, afterFresh.newest)
        assertTrue(afterFresh.canSend(isReachable = true))
    }

    /** Astra blocker 3: refused edit returned via `giveBack` stays isolated from `beforeEdit` so Cancel restores prior draft cleanly. */
    @Test fun refusedEditDoesNotCorruptOrMergeIntoBeforeEdit() {
        val priorReply = ComposerStore.Slot<ThreadFile>(
            bubbles = listOf(ComposerBubble("See you at 8")),
            target = ComposerTarget.Reply(waMsg),
        )
        val refusedEdit = ReturnedSend(
            bubbles = listOf(ComposerBubble("Dinner on Saturday?")),
            target = ComposerTarget.EditMessage(tgMsg, tg),
            chat = tg,
        )

        val restored = priorReply.giveBack(listOf(refusedEdit)) { it }
        assertEquals("Dinner on Saturday?", restored.text)
        assertEquals(ComposerTarget.EditMessage(tgMsg, tg), restored.target)
        assertEquals(1, restored.bubbles.size)

        // Cancelling the refused edit restores the ORIGINAL draft & reply target untouched.
        val afterCancel = restored.clear()
        assertEquals(priorReply, afterCancel)
        assertEquals("See you at 8", afterCancel.text)
        assertEquals(ComposerTarget.Reply(waMsg), afterCancel.target)
    }

    @Test fun forwardSheetStatePreservesMayHaveGoneLockAcrossBackAndReselect() {
        val newest = listOf(message(id = "msg:whatsapp|whatsapp:${wa.key}/20", text = "Latest"))
        var sheet = ForwardSheetState().update(wa) { it.afterRefresh(Result.success(newest)) }

        // While sending, Back is blocked.
        val (started, _) = sheet.of(wa).tryBeginSend(isReachable = true)!!
        sheet = sheet.update(wa) { started }
        assertFalse("Back must be disabled while forward is in flight", sheet.canGoBack(wa))

        // After MayHaveGone, Back is allowed, but re-selecting `wa` preserves the terminal lock.
        val unsure = ChatAnswerEnd.Answered("dec_11", ActionState.Failed(ActionFailure.of(CallError.TimedOut)))
        sheet = sheet.update(wa) { it.afterSend(unsure, appName = "WhatsApp").state }
        assertTrue(sheet.canGoBack(wa))

        // Navigate back to picker, pick another chat `tg` (still sendable), then re-select `wa`.
        assertFalse(sheet.of(tg).isUnsure)
        assertTrue("Re-selecting wa must keep isUnsure lock", sheet.of(wa).isUnsure)
        assertFalse(sheet.of(wa).canSend(isReachable = true))
        assertNull(sheet.of(wa).tryBeginSend(isReachable = true))
    }
}
