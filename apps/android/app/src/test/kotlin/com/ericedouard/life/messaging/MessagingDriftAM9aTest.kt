package com.ericedouard.life.messaging

import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.ChatPicture
import com.ericedouard.life.connector.ChatRow
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.ListedNetwork
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.NetworkReach
import com.ericedouard.life.connector.PageChat
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests covering Amendment Order A-M9a (#5493, #5412, #5409, #5410, #5339). */
class MessagingDriftAM9aTest {
    /** #5493 — Bottom tabs stay visible in conversations until typing (`isImeVisible`) or focus dialog. */
    @Test fun chatPageKeepsTabsVisible() {
        val page = ChatPage(ChatTarget(chat = "chat:whatsapp|room-1"), name = "Ana")
        assertFalse(page.hidesTabs)
    }

    /** #5412 — `ChatPicture.oneID`, `.ids`, and `ChatFaceIdentity` never expose participant stacks as a group icon. */
    @Test fun chatFaceUsesSingleConversationIdOnly() {
        val own = ChatPicture(id = "pic-own")
        val singleStack = ChatPicture(id = null, stack = listOf("p1"))
        val multiStack = ChatPicture(id = null, stack = listOf("p1", "p2"), more = 3)
        val mixed = ChatPicture(id = "pic-own", stack = listOf("p1"))

        assertEquals("pic-own", own.oneID)
        assertEquals(listOf("pic-own"), own.ids)

        assertNull(singleStack.oneID)
        assertTrue(singleStack.ids.isEmpty())

        assertNull(multiStack.oneID)
        assertTrue(multiStack.ids.isEmpty())

        assertNull(mixed.oneID)
        assertTrue(mixed.ids.isEmpty())

        val directOrg = ChatFaceIdentity.of("Acme", partyKind = "organization", picture = own, isGroup = false)
        assertTrue(directOrg.isOrganization)
        assertEquals("pic-own", directOrg.pictureId)

        val groupWithOrgKind = ChatFaceIdentity.of("Crew", partyKind = "organization", picture = multiStack, isGroup = true)
        assertFalse("Groups always render round", groupWithOrgKind.isOrganization)
        assertNull("Group stack never supplies avatar id", groupWithOrgKind.pictureId)
    }

    /** #5409 — `PageChat.memberNames` decodes cleanly and renders single-line roster until typing replaces it. */
    @Test fun pageChatDecodesMemberNamesAndPrefersTypingLine() {
        val group = wireJson.decodeFromString<PageChat>(
            """{"ref":"chat:whatsapp|g1","name":"Climbing","isGroup":true,"members":3,"memberNames":["Ana","Ben","Cleo"]}""",
        )
        assertEquals(listOf("Ana", "Ben", "Cleo"), group.memberNames)
        assertEquals("Ana, Ben, Cleo", group.headerSubtitle(emptyList()))
        assertEquals("Ben is typing", group.headerSubtitle(listOf("Ben")))

        val blankRoster = group.copy(memberNames = listOf(" ", ""))
        assertEquals("WhatsApp · 3 people", blankRoster.headerSubtitle(emptyList()))

        val noRoster = wireJson.decodeFromString<PageChat>(
            """{"ref":"chat:telegram|g2","name":"Weekend","isGroup":true,"members":5}""",
        )
        assertNull(noRoster.memberNames)
        assertEquals("Telegram · 5 people", noRoster.headerSubtitle(emptyList()))

        val direct = PageChat(ref = "chat:whatsapp|u1", name = "Ana", isGroup = false, memberNames = listOf("Ana"))
        assertEquals("WhatsApp", direct.headerSubtitle(emptyList()))
        assertEquals("typing…", direct.headerSubtitle(listOf("Ana")))
    }

    /** #5410 — `CallCard` presentation distinguishes direction, unanswered outgoing, `0 s` vs unknown, and TalkBack label. */
    @Test fun callCardPresentationAndDurationFormatting() {
        assertNull(ChatMessage.Call(seconds = null).formattedDuration)
        assertNull(ChatMessage.Call(seconds = -3).formattedDuration)
        assertEquals("0 s", ChatMessage.Call(seconds = 0).formattedDuration)
        assertEquals("45 s", ChatMessage.Call(seconds = 45).formattedDuration)
        assertEquals("2 min", ChatMessage.Call(seconds = 90).formattedDuration)
        assertEquals("1 h", ChatMessage.Call(seconds = 3600).formattedDuration)
        assertEquals("1 h 5 min", ChatMessage.Call(seconds = 3900).formattedDuration)

        val missedIn = ChatMessage.Call(seconds = null, video = false, missed = true).presentation(fromMe = false, time = "21:04")
        assertTrue(missedIn.isMissedIncoming)
        assertEquals("Missed call", missedIn.title)
        assertEquals("21:04", missedIn.detail)
        assertEquals("Missed call, 21:04", missedIn.accessibilityLabel)

        val missedOut = ChatMessage.Call(seconds = null, video = true, missed = true).presentation(fromMe = true, time = "21:04")
        assertFalse(missedOut.isMissedIncoming)
        assertEquals("Outgoing video call", missedOut.title)
        assertEquals("No answer · 21:04", missedOut.detail)
        assertEquals("Outgoing video call, No answer, 21:04", missedOut.accessibilityLabel)

        val zeroAnswered = ChatMessage.Call(seconds = 0, video = false, missed = false).presentation(fromMe = false, time = "09:15")
        assertFalse(zeroAnswered.isMissedIncoming)
        assertEquals("Incoming call", zeroAnswered.title)
        assertEquals("0 s · 09:15", zeroAnswered.detail)
        assertEquals("Incoming call, 0 s, 09:15", zeroAnswered.accessibilityLabel)

        val unknownDuration = ChatMessage.Call(seconds = null, video = true, missed = false).presentation(fromMe = true, time = "09:15")
        assertEquals("Outgoing video call", unknownDuration.title)
        assertEquals("09:15", unknownDuration.detail)
        assertEquals("Outgoing video call, 09:15", unknownDuration.accessibilityLabel)
    }

    /** #5339 — Merged person chats resolve head-network reach from a fresher page read when newer than or absent from list. */
    @Test fun mergedPersonChatUsesFresherPageNetworkReach() {
        val older = Instant.parse("2026-12-25T10:00:00Z")
        val newer = Instant.parse("2026-12-25T10:05:00Z")
        val waMember = PageChat.Member(ref = "chat:whatsapp|p1", last = ChatRow.Newest("m1", newer))
        val tgMember = PageChat.Member(ref = "chat:telegram|p1", last = ChatRow.Newest("m2", older))
        val mergedChat = PageChat(
            ref = null,
            person = "person_123",
            name = "Ana",
            merged = listOf(waMember, tgMember),
            networkReach = NetworkReach(state = "ready", why = null, reads = true),
        )
        assertEquals("whatsapp", mergedChat.headNetwork)

        val staleList = listOf(
            ListedNetwork(source = "whatsapp", label = "WhatsApp", state = "down", why = "Disconnected"),
            ListedNetwork(source = "telegram", label = "Telegram", state = "down", why = "Disconnected"),
        )

        // Page is fresher than list -> head member (`whatsapp`) gets page's `ready`, enabling sends & drafts.
        val resolvedHead = effectiveNetworkReach("whatsapp", mergedChat, newer, staleList, older)!!
        assertEquals("ready", resolvedHead.state)
        assertTrue(MessagingReach.canSend(false, sendsFromHere = true, listOf(resolvedHead), "whatsapp"))
        assertTrue(MessagingReach.canSendDraft(false, sendsFromHere = true, listOf(resolvedHead), "whatsapp"))

        // Non-head member (`telegram`) stays on list reach.
        val resolvedOther = effectiveNetworkReach("telegram", mergedChat, newer, staleList, older)!!
        assertEquals("down", resolvedOther.state)
        assertFalse(MessagingReach.canSend(false, sendsFromHere = true, listOf(resolvedOther), "telegram"))

        // List fresher than or equal to page -> list wins when entry is present.
        val fromNewerList = effectiveNetworkReach("whatsapp", mergedChat, older, staleList, newer)!!
        assertEquals("down", fromNewerList.state)
        assertFalse(MessagingReach.canSend(false, sendsFromHere = true, listOf(fromNewerList), "whatsapp"))

        // List missing head network -> falls back to page reach even when list is newer.
        val missingInList = effectiveNetworkReach("whatsapp", mergedChat, older, emptyList(), newer)!!
        assertEquals("ready", missingInList.state)
    }

    /** #5339 — `Chats.networksForReach` resolves open-page reach even before the chat list loads (`list.newest == null`). */
    @Test fun chatsNetworksForReachHandlesPreListLoadAndFresherPage() = runBlocking {
        FakeLife().use { life ->
            val store = FakeLife.Memory(life.pair())
            val client = MCPClient(store)
            val chats = Chats(api = { store.held?.let { LifeAPI(client, it.pairingId) } }, keptByPerson = { true })
            val target = ChatTarget(person = "person_123")
            val pageJson = """
                {
                  "chat": {
                    "person": "person_123",
                    "name": "Ana",
                    "isGroup": false,
                    "members": 2,
                    "merged": [
                      {"ref": "chat:whatsapp|p1", "last": {"id": "m1", "at": "2026-12-25T10:05:00Z"}},
                      {"ref": "chat:telegram|p1", "last": {"id": "m2", "at": "2026-12-25T10:00:00Z"}}
                    ],
                    "networkReach": {"state": "ready", "reads": true}
                  },
                  "messages": [],
                  "isStart": true
                }
            """.trimIndent()
            val listJson = """
                {
                  "version": "v1",
                  "chats": [],
                  "networkReach": [
                    {"source": "whatsapp", "label": "WhatsApp", "state": "down", "why": "Disconnected"},
                    {"source": "telegram", "label": "Telegram", "state": "down", "why": "Disconnected"}
                  ],
                  "owner": {"sendsFromHere": true}
                }
            """.trimIndent()
            life.answer = { tool -> if (tool == "read_messaging_chat_page") pageJson else listJson }

            // Pre-list-load (`list.newest == null`): head network resolves from page reach.
            assertNull(chats.list.newest)
            val page = chats.page(target)
            page.open()
            assertNotNull(page.chat)
            assertNull(chats.list.newest)

            val preListHead = chats.networksForReach(target, "whatsapp")!!
            assertEquals("ready", preListHead.firstOrNull { it.source == "whatsapp" }?.state)
            assertTrue(MessagingReach.canSend(false, sendsFromHere = null, preListHead, "whatsapp"))
            assertTrue(MessagingReach.canSendDraft(false, sendsFromHere = null, preListHead, "whatsapp"))
            assertNull("Non-head member stays null while list is unread", chats.networksForReach(target, "telegram"))

            // Load stale list, then refresh page so page.loadedAt > list.loadedAt.
            assertTrue(chats.list.refresh())
            assertNotNull(chats.list.newest)
            delay(20)
            page.refresh()

            val afterFresherPage = chats.networksForReach(target, "whatsapp")!!
            assertEquals("ready", afterFresherPage.firstOrNull { it.source == "whatsapp" }?.state)
            assertEquals("down", afterFresherPage.firstOrNull { it.source == "telegram" }?.state)
            assertTrue(MessagingReach.canSend(false, sendsFromHere = true, afterFresherPage, "whatsapp"))
            assertFalse(MessagingReach.canSend(false, sendsFromHere = true, afterFresherPage, "telegram"))
            assertEquals(chats.list.newest?.networks, chats.networksForReach(target, null))
        }
    }
}
