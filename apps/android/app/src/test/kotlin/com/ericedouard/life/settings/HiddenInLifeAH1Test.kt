package com.ericedouard.life.settings

import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.connector.ChatMarksChange
import com.ericedouard.life.connector.ChatMarksResult
import com.ericedouard.life.connector.ChatRow
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.PageChat
import com.ericedouard.life.connector.ReadTo
import com.ericedouard.life.connector.changeHiddenInLife
import com.ericedouard.life.connector.readAgentWork
import com.ericedouard.life.connector.readChatList
import com.ericedouard.life.connector.readChatPage
import com.ericedouard.life.connector.readLifeConversation
import com.ericedouard.life.connector.readPeople
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.messaging.ChatListModel
import com.ericedouard.life.messaging.ChatListShape
import java.io.File
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests covering Amendment Order A-H1 (Hide in Life, #5468). */
class HiddenInLifeAH1Test {
    private fun toolArguments(life: FakeLife, toolName: String): JsonObject =
        life.bodies.last { "\"$toolName\"" in it }
            .let { wireJson.parseToJsonElement(it).jsonObject["params"]!!.jsonObject["arguments"]!!.jsonObject }

    private fun readFixture(name: String) = File("../../../fixtures/wire/life/$name").readText()

    /** `includeHidden: true` is serialized on all 5 read routes and omitted when false. */
    @Test fun includeHiddenSerializesOnAllFiveReadRoutes() = runBlocking {
        FakeLife().use { life ->
            val store = FakeLife.Memory(life.pair())
            val api = LifeAPI(MCPClient(store), store.held!!.pairingId)
            life.answer = { tool ->
                when (tool) {
                    "read_chat_list" -> """{"version":"v1","chats":[],"networkReach":[]}"""
                    "read_messaging_chat_page" -> """{"chat":{"ref":"chat:whatsapp|1","name":"Ana"},"messages":[],"isStart":true}"""
                    "read_life_conversation" -> readFixture("read_life_conversation.json")
                    "read_people_and_organizations" -> """{"people":[]}"""
                    "read_agent_work" -> """{"work":[]}"""
                    else -> """{"ok":true}"""
                }
            }

            api.readChatList(isArchived = false, isByPerson = false, includeHidden = true)
            assertEquals(true, toolArguments(life, "read_chat_list")["includeHidden"]?.jsonPrimitive?.booleanOrNull)

            api.readChatPage(ChatTarget(chat = "chat:whatsapp|1"), includeHidden = true)
            assertEquals(true, toolArguments(life, "read_messaging_chat_page")["includeHidden"]?.jsonPrimitive?.booleanOrNull)

            api.readLifeConversation(includeHidden = true)
            assertEquals(true, toolArguments(life, "read_life_conversation")["includeHidden"]?.jsonPrimitive?.booleanOrNull)

            api.readPeople(includeHidden = true)
            assertEquals(true, toolArguments(life, "read_people_and_organizations")["includeHidden"]?.jsonPrimitive?.booleanOrNull)

            api.readAgentWork(includeHidden = true)
            assertEquals(true, toolArguments(life, "read_agent_work")["includeHidden"]?.jsonPrimitive?.booleanOrNull)

            // Default (includeHidden = false) omits the flag.
            api.readChatList(isArchived = false, isByPerson = false)
            assertNull(toolArguments(life, "read_chat_list")["includeHidden"])
            api.readPeople()
            assertNull(toolArguments(life, "read_people_and_organizations")["includeHidden"])
        }
    }

    /** `ChatMarksChange` encodes `chats`, `person`, and `matter` scopes with `hiddenInLife`, and decodes `ChatMarksResult`. */
    @Test fun hiddenInLifeMarksAndMatterScopeRoundTrip() = runBlocking {
        FakeLife().use { life ->
            val store = FakeLife.Memory(life.pair())
            val api = LifeAPI(MCPClient(store), store.held!!.pairingId)
            life.answer = {
                """{"marks":[{"scope":"matter_abc","hiddenInLife":true}]}"""
            }

            val matterResult = api.changeHiddenInLife(ChatMarksChange(ChatMarksChange.Scope.Matter("matter_abc"), hiddenInLife = true))
            val args = toolArguments(life, "change_local_chat_state")
            assertEquals("matter_abc", args["matter"]?.jsonPrimitive?.content)
            assertEquals(true, args["hiddenInLife"]?.jsonPrimitive?.booleanOrNull)
            assertEquals(listOf(ChatMarksResult.Scope(scope = "matter_abc", hiddenInLife = true)), matterResult.marks)

            val personArgs = ChatMarksChange(ChatMarksChange.Scope.Person("person:ana"), hiddenInLife = false).toArguments()
            assertEquals("person:ana", personArgs["person"]?.jsonPrimitive?.content)
            assertEquals(false, personArgs["hiddenInLife"]?.jsonPrimitive?.booleanOrNull)

            val chatArgs = ChatMarksChange(ChatMarksChange.Scope.Chats(listOf(ReadTo("chat:whatsapp|1", null))), hiddenInLife = true).toArguments()
            assertEquals("chat:whatsapp|1", chatArgs["chats"]!!.jsonArray.single().jsonObject["chat"]?.jsonPrimitive?.content)
            assertEquals(true, chatArgs["hiddenInLife"]?.jsonPrimitive?.booleanOrNull)

            val personNotify = wireJson.decodeFromString<PageChat.PersonNotify>("""{"person":"person:ana","notify":"quiet","hiddenInLife":true}""")
            assertEquals(true, personNotify.hiddenInLife)
        }
    }

    /** Live `SettingsView.hiddenInLife` beats cached marks; single-chat rows hidden only via their person target `.Person`. */
    @Test fun liveVisibilityBeatsCachedMarksAndAlignsPersonScope() {
        val last = ChatRow.Last("m1", Instant.EPOCH)
        val rowStaleHidden = ChatRow(
            ref = "chat:whatsapp|1",
            person = "person:ana",
            source = "whatsapp",
            name = "Ana",
            last = last,
            marks = ChatRow.Marks(hiddenInLife = true),
        )
        // Live settings show nothing hidden -> stale cached mark must NOT show "Show in Life".
        val actionLiveShown = rowStaleHidden.hiddenInLifeAction(HiddenInLife())
        assertEquals(HiddenInLifeTarget.Chat("chat:whatsapp|1", "Ana"), actionLiveShown?.target)
        assertFalse(actionLiveShown!!.isHidden)

        // Single-chat row hidden only via its person -> targets `.Person` so Show actually unhides.
        val hiddenByPerson = HiddenInLife(people = listOf(HiddenInLife.Person(ref = "person:ana", name = "Ana")))
        val actionViaPerson = rowStaleHidden.copy(marks = ChatRow.Marks(hiddenInLife = false)).hiddenInLifeAction(hiddenByPerson)
        assertEquals(HiddenInLifeTarget.Person("person:ana", "Ana"), actionViaPerson?.target)
        assertTrue(actionViaPerson!!.isHidden)

        // `privacy/hidden` deep link opens Privacy > Hidden.
        val emptyView = SettingsView(sections = emptyList(), settings = emptyList())
        val opening = SettingsMap.openingOfLink("privacy/hidden", emptyView)
        assertEquals(
            listOf(SettingsPath.Area(SettingsArea.Privacy), SettingsPath.Privacy(PrivacyPage.Hidden)),
            opening?.path,
        )
    }

    /** Temporary reveal turns off and purges caches on Settings exit, backgrounding, or closing the last hidden view. */
    @Test fun temporaryRevealPurgesOnLeaveAndBackground() {
        val purges = mutableListOf<Boolean>()
        val controller = HiddenRevealController(onPurge = { purges += it })

        assertFalse(controller.showsHiddenInLife)
        assertTrue(controller.setRevealing(true))
        val revealedTicket = controller.beginRead()
        assertTrue(revealedTicket.includeHidden)
        assertFalse("Revealed reads must never persist to disk", controller.shouldPersistCache(revealedTicket))

        // Leaving Settings resets reveal, bumps epoch, purges details, and invalidates the in-flight ticket.
        assertTrue(controller.onLeftSettings())
        assertFalse(controller.showsHiddenInLife)
        assertEquals(listOf(true), purges)
        assertFalse(controller.isReadCurrent(revealedTicket))

        // Backgrounding while a hidden detail view is open resets and purges.
        val viewId = controller.beginView()
        assertTrue(controller.resetForBackground())
        assertEquals(listOf(true, true), purges)
        assertFalse("Already cleared view should be a no-op", controller.endView(viewId))

        // Closing the last hidden view purges immediately.
        val v2 = controller.beginView()
        assertTrue(controller.endView(v2))
        assertEquals(listOf(true, true, true), purges)

        // Hiding bumps epoch and purges lists without closing detail pages (`clearDetails = false`).
        controller.afterHide()
        assertEquals(listOf(true, true, true, false), purges)
    }

    /** Stale background revealed read finishing after reveal ends is dropped by `ChatListModel` epoch fencing. */
    @Test fun staleRevealedReadIsDroppedAfterRevealEnds() = runBlocking {
        FakeLife().use { life ->
            val store = FakeLife.Memory(life.pair())
            val client = MCPClient(store)
            val controller = HiddenRevealController()
            val listModel = ChatListModel(
                api = { store.held?.let { LifeAPI(client, it.pairingId) } },
                isArchived = false,
                showsHiddenInLife = { controller.showsHiddenInLife },
                hiddenEpoch = { controller.epoch },
            ) { ChatListShape() }

            val entered = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            life.answer = {
                entered.complete(Unit)
                runBlocking { release.await() }
                """{"version":"v-hidden","chats":[{"ref":"chat:whatsapp|secret","source":"whatsapp","name":"Secret","last":{"id":"m1","at":"2026-12-25T10:00:00Z"}}],"networkReach":[]}"""
            }

            controller.setRevealing(true)
            val inFlight = async { listModel.refresh() }
            entered.await()

            // End reveal BEFORE the in-flight response lands.
            controller.onLeftSettings()
            release.complete(Unit)
            assertFalse("Stale revealed read must be dropped", inFlight.await())
            assertTrue("Revealed chat must never populate the list", listModel.rows.isEmpty())
            assertNull(listModel.newest)
        }
    }
}
