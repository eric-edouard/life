package com.ericedouard.life.settings

import com.ericedouard.life.messaging.hiddenInLifeAction
import com.ericedouard.life.messaging.hiddenInLifeActions

import com.ericedouard.life.connector.ReadCache
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.matters.Matters
import com.ericedouard.life.messaging.ChatListModel
import com.ericedouard.life.messaging.ChatListShape
import com.ericedouard.life.connector.ChatMarksChange
import com.ericedouard.life.connector.ChatMarksResult
import com.ericedouard.life.messaging.ChatRow
import com.ericedouard.life.messaging.ChatTarget
import com.ericedouard.life.messaging.PageChat
import com.ericedouard.life.connector.ReadTo
import com.ericedouard.life.connector.changeHiddenInLife
import com.ericedouard.life.messaging.readChatList
import com.ericedouard.life.messaging.readChatPage
import com.ericedouard.life.people.readPeople
import com.ericedouard.life.settings.agents.readAgentWork
import com.ericedouard.life.thread.readLifeConversation
import java.io.File
import java.nio.file.Files
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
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
                    "read_agent_work" -> """{"running":[]}"""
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

    @Test fun oneToOneChatInfoExposesIndependentChatAndPersonHideToggles() {
        val dm = PageChat(
            ref = "chat:whatsapp|1",
            person = "person:ana",
            name = "Ana Silva",
            marks = ChatRow.Marks(hiddenInLife = false),
        )
        val hiddenChatOnly = HiddenInLife(
            chats = listOf(HiddenInLife.Chat(ref = "chat:whatsapp|1", name = "Ana Silva", source = "whatsapp")),
        )
        val actions = dm.hiddenInLifeActions(hiddenChatOnly)
        assertEquals(2, actions.size)
        assertEquals(HiddenInLifeTarget.Chat("chat:whatsapp|1", "Ana Silva"), actions[0].target)
        assertTrue(actions[0].isHidden)
        assertEquals(HiddenInLifeTarget.Person("person:ana", "Ana Silva"), actions[1].target)
        assertFalse(actions[1].isHidden)

        // Group chat without a person exposes only the chat toggle.
        val group = dm.copy(person = null, isGroup = true)
        val groupActions = group.hiddenInLifeActions(HiddenInLife())
        assertEquals(1, groupActions.size)
        assertEquals(HiddenInLifeTarget.Chat("chat:whatsapp|1", "Ana Silva"), groupActions[0].target)
    }

    /** Temporary reveal turns off and purges caches on Settings exit, backgrounding, or closing the last hidden view. */
    @Test fun temporaryRevealPurgesOnLeaveAndBackground() {
        val purges = mutableListOf<Boolean>()
        val controller = HiddenRevealController(onPurge = { purges += it })

        assertFalse(controller.showsHiddenInLife)
        assertTrue(shouldPublishHomeGlance(controller.showsHiddenInLife))
        assertTrue(controller.setRevealing(true))
        assertFalse("HomeGlance must never publish during temporary reveal", shouldPublishHomeGlance(controller.showsHiddenInLife))

        // Backgrounding resets reveal, bumps epoch, and purges details.
        assertTrue(controller.resetForBackground())
        assertFalse(controller.showsHiddenInLife)
        assertTrue(shouldPublishHomeGlance(controller.showsHiddenInLife))
        assertEquals(listOf(true), purges)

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
            controller.resetForBackground()
            release.complete(Unit)
            assertFalse("Stale revealed read must be dropped", inFlight.await())
            assertTrue("Revealed chat must never populate the list", listModel.rows.isEmpty())
            assertNull(listModel.newest)
        }
    }

    /** Revealed `ChatListModel` reads never write to `ReadCache` and skip cache hydration while revealed. */
    @Test fun revealedChatListReadSkipsReadCacheAndHydration() = runBlocking {
        val dir = Files.createTempDirectory("ah1-cache-test").toFile()
        try {
            FakeLife().use { life ->
                val store = FakeLife.Memory(life.pair())
                val pairingId = store.held!!.pairingId
                val client = MCPClient(store)
                val cache = ReadCache(dir) { pairingId }
                val controller = HiddenRevealController()
                var reply = """{"version":"v-normal","chats":[{"ref":"chat:whatsapp|normal","source":"whatsapp","name":"Normal","last":{"id":"m1","at":"2026-12-25T10:00:00Z"}}],"networkReach":[]}"""
                life.answer = { reply }

                val listModel = ChatListModel(
                    api = { store.held?.let { LifeAPI(client, it.pairingId) } },
                    isArchived = false,
                    cache = cache,
                    showsHiddenInLife = { controller.showsHiddenInLife },
                    hiddenEpoch = { controller.epoch },
                ) { ChatListShape() }

                // Normal read caches to disk.
                assertTrue(listModel.refresh())
                val cachedBefore = cache.read(pairingId, ChatListModel.CACHE_NAME)
                assertTrue(cachedBefore != null && "Normal" in cachedBefore)

                // Revealed read must NOT overwrite disk cache with secret chats.
                controller.setRevealing(true)
                reply = """{"version":"v-secret","chats":[{"ref":"chat:whatsapp|secret","source":"whatsapp","name":"Secret","last":{"id":"m2","at":"2026-12-25T10:01:00Z"}}],"networkReach":[]}"""
                assertTrue(listModel.refresh())
                val cachedAfter = cache.read(pairingId, ChatListModel.CACHE_NAME)
                assertEquals(cachedBefore, cachedAfter)
                assertFalse("Secret" in cachedAfter.orEmpty())

                // Hydrating while revealed skips ReadCache completely.
                val hydratedWhileRevealed = ChatListModel(
                    api = { store.held?.let { LifeAPI(client, it.pairingId) } },
                    isArchived = false,
                    cache = cache,
                    showsHiddenInLife = { controller.showsHiddenInLife },
                    hiddenEpoch = { controller.epoch },
                ) { ChatListShape() }
                assertTrue(hydratedWhileRevealed.rows.isEmpty())

                // Purge clears both memory and disk cache.
                listModel.purgeInMemoryAndDisk()
                assertTrue(listModel.rows.isEmpty())
                assertNull(cache.read(pairingId, ChatListModel.CACHE_NAME))
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    /** In-flight `Matters.read(id)` finishing after `hiddenEpoch` bumps must not write a revealed matter back. */
    @Test fun staleMatterReadIsDroppedAfterHiddenEpochChanges() = runBlocking {
        FakeLife().use { life ->
            val store = FakeLife.Memory(life.pair())
            val client = MCPClient(store)
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            val controller = HiddenRevealController()
            val matters = Matters(
                api = { store.held?.let { LifeAPI(client, it.pairingId) } },
                scope = scope,
                hiddenEpoch = { controller.epoch },
            )
            try {
                val entered = CompletableDeferred<Unit>()
                val release = CompletableDeferred<Unit>()
                life.answer = {
                    entered.complete(Unit)
                    runBlocking { release.await() }
                    """{"id":"matter_birch","name":"Secret Birch Matter","status":"moving","lifecycle":"open","control":"life"}"""
                }

                controller.setRevealing(true)
                val inFlight = async { matters.read("matter_birch") }
                entered.await()

                controller.resetForBackground()
                matters.forget()
                release.complete(Unit)
                assertNull("read should decode cleanly and drop silently on epoch mismatch", inFlight.await())

                assertNull("Stale matter read must not repopulate Matters.pages", matters["matter_birch"])
            } finally {
                scope.cancel()
            }
        }
    }
}
