package com.ericedouard.life.pluginchat

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class PluginChatTest {
    private val life = FakeLife()

    @After
    fun stop() = life.close()

    private fun api(): LifeAPI {
        val creds = life.pair()
        return LifeAPI(MCPClient(FakeLife.Memory(creds)), creds.pairingId)
    }

    private fun emptyStateJson(
        name: String = "Side chat",
        modelId: String = "example-large",
        modelName: String = "Example Large",
        continueConversation: Boolean = true,
        knowsSituation: Boolean = true,
        accessToLife: Boolean = false,
        deletion: String? = null,
        unavailable: String? = null,
    ): String = """
        {
          "name": "$name",
          "model": {"id": "$modelId", "name": "$modelName"},
          "models": [
            {"id": "example-large", "name": "Example Large"},
            {"id": "example-small", "name": "Example Small"}
          ],
          "switches": {
            "continueConversation": $continueConversation,
            "knowsSituation": $knowsSituation,
            "accessToLife": $accessToLife
          },
          "messages": [],
          "isReplying": false,
          "deletion": ${if (deletion == null) "null" else "\"$deletion\""},
          "unavailable": ${if (unavailable == null) "null" else "\"$unavailable\""}
        }
    """.trimIndent()

    @Test
    fun availability204MeansNoPillRowAnd200ShowsName() = runBlocking {
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ api }, scope, mainDispatcher = Dispatchers.Unconfined)

            // Default FakeLife /plugin-chat returns 204.
            model.refreshAvailability()
            assertNull(model.state)
            assertNull(model.entryName)

            life.pluginChat = { exchange ->
                exchange.answer(200, emptyStateJson(name = "Side chat"))
            }
            model.refreshAvailability()
            assertEquals("Side chat", model.entryName)
            assertTrue(model.isEmptyChat)
            assertFalse(model.canAskDeleteOnBack)
            assertEquals(
                PluginChatSwitches(continueConversation = true, knowsSituation = true, accessToLife = false),
                model.effectiveSwitches,
            )
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun switchCouplingRulesAccessForcesSituationOn() {
        val initial = PluginChatSwitches(continueConversation = false, knowsSituation = false, accessToLife = false)
        val withAccess = initial.withAccessToLife(true)
        assertTrue(withAccess.accessToLife)
        assertTrue(withAccess.knowsSituation)

        // Situation cannot go off while Access is on.
        val triedOff = withAccess.withKnowsSituation(false)
        assertTrue(triedOff.accessToLife)
        assertTrue(triedOff.knowsSituation)

        // Turning Access off keeps Situation on, and now Situation can be turned off.
        val accessOff = triedOff.withAccessToLife(false)
        assertFalse(accessOff.accessToLife)
        assertTrue(accessOff.knowsSituation)
        assertFalse(accessOff.withKnowsSituation(false).knowsSituation)
    }

    @Test
    fun ndjsonStreamParsesChatReplyAndKeepalives() = runBlocking {
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val streamDone = CountDownLatch(1)
        try {
            val model = PluginChatModel(
                { api },
                scope,
                mainDispatcher = Dispatchers.Unconfined,
                reconnectDelayMs = { 5_000L },
            )
            val chattingState = """
                {
                  "name": "Side chat",
                  "model": {"id": "example-large", "name": "Example Large"},
                  "models": [{"id": "example-large", "name": "Example Large"}],
                  "switches": {"continueConversation": false, "knowsSituation": true, "accessToLife": false},
                  "messages": [{"id": "m1", "by": "owner", "text": "Is Thursday overloaded?", "at": "2026-12-28T10:00:00Z", "ended": "done"}],
                  "isReplying": true,
                  "deletion": null,
                  "unavailable": null
                }
            """.trimIndent().replace("\n", "")

            val ndjson = listOf(
                "",
                """{"chat":$chattingState}""",
                "",
                """{"reply":"Yes. You booked four hours"}""",
                """{"reply":"Yes. You booked four hours into a two hour gap."}""",
            ).joinToString("\n") + "\n"

            life.pluginChat = { exchange ->
                if (exchange.requestURI.path == "/plugin-chat/stream") {
                    exchange.answer(200, ndjson, "application/x-ndjson")
                    streamDone.countDown()
                } else {
                    exchange.answer(204)
                }
            }

            val job = launch(Dispatchers.IO) { model.followStream() }
            assertTrue(streamDone.await(5, TimeUnit.SECONDS))
            withTimeout(2_000L) {
                while (model.streamingReply != "Yes. You booked four hours into a two hour gap.") {
                    yield()
                }
            }
            assertTrue(model.hasMessages)
            assertTrue(model.canAskDeleteOnBack)
            assertEquals("Yes. You booked four hours into a two hour gap.", model.streamingReply)
            job.cancel()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun streamRefreshesExpiredBearerToken() = runBlocking {
        val creds = life.pair()
        life.accessToken = "access-expired-on-server"
        val api = LifeAPI(MCPClient(FakeLife.Memory(creds)), creds.pairingId)
        val received = mutableListOf<PluginChatEvent>()
        val oneLine = """{"chat":${emptyStateJson().replace("\n", "")}}""" + "\n"

        life.pluginChat = { exchange ->
            exchange.answer(200, oneLine, "application/x-ndjson")
        }

        api.streamPluginChat(onGone = {}, onEvent = { received += it })
        assertEquals(1, life.refreshes)
        assertEquals(1, received.size)
        assertTrue(received.single() is PluginChatEvent.Chat)
    }

    @Test
    fun sendModelStopAndRefusalWireContract() = runBlocking {
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val requests = Collections.synchronizedList(mutableListOf<Pair<String, String>>())
        try {
            val model = PluginChatModel(
                { api },
                scope,
                mainDispatcher = Dispatchers.Unconfined,
                newId = { "uuid-1" },
            )
            model.applyState(
                PluginChatState(
                    name = "Side chat",
                    model = PluginChatModelChoice("example-large", "Example Large"),
                    models = listOf(
                        PluginChatModelChoice("example-large", "Example Large"),
                        PluginChatModelChoice("example-small", "Example Small"),
                    ),
                    switches = PluginChatSwitches(continueConversation = false, knowsSituation = false, accessToLife = false),
                ),
            )
            model.toggleAccessToLife(true)
            assertTrue(model.effectiveSwitches.accessToLife)
            assertTrue(model.effectiveSwitches.knowsSituation)

            val done = CountDownLatch(1)
            life.pluginChat = { exchange ->
                val body = exchange.requestBody.readBytes().decodeToString()
                requests += exchange.requestURI.path to body
                exchange.answer(202)
                done.countDown()
            }

            model.draftText = "Hello there"
            assertTrue(model.send())
            assertTrue(done.await(5, TimeUnit.SECONDS))
            assertEquals("", model.draftText)
            assertEquals("/plugin-chat/send", requests[0].first)
            val sentJson = Json.parseToJsonElement(requests[0].second).jsonObject
            assertEquals("uuid-1", sentJson["id"]!!.jsonPrimitive.content)
            assertEquals("Hello there", sentJson["text"]!!.jsonPrimitive.content)
            assertEquals("example-large", sentJson["model"]!!.jsonPrimitive.content)
            val sentSwitches = sentJson["switches"]!!.jsonObject
            assertTrue(sentSwitches["accessToLife"]!!.jsonPrimitive.boolean)
            assertTrue(sentSwitches["knowsSituation"]!!.jsonPrimitive.boolean)
            assertFalse(sentSwitches["continueConversation"]!!.jsonPrimitive.boolean)

            // 409 plain-text refusal restores draft and surfaces exact sentence.
            val refusalDone = CountDownLatch(1)
            model.applyState(
                PluginChatState(
                    name = "Side chat",
                    model = PluginChatModelChoice("example-large", "Example Large"),
                    messages = listOf(PluginChatMessage("uuid-1", "owner", "Hello there", "2026-12-28T10:00:00Z", "done")),
                    isReplying = false,
                ),
            )
            life.pluginChat = { exchange ->
                exchange.answer(409, "Already replying to a message.", "text/plain")
                refusalDone.countDown()
            }
            model.draftText = "Second try"
            assertTrue(model.send())
            assertTrue(refusalDone.await(5, TimeUnit.SECONDS))
            withTimeout(2_000L) {
                while (model.error == null) yield()
            }
            assertEquals("Already replying to a message.", model.error)
            assertEquals("Second try", model.draftText)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun deleteFlowRetryingUnavailableAndTryAgain() = runBlocking {
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val paths = Collections.synchronizedList(mutableListOf<String>())
        try {
            val model = PluginChatModel({ api }, scope, mainDispatcher = Dispatchers.Unconfined, newId = { "retry-1" })

            // Failed answer offers tryAgain sending the last owner message.
            val failedState = PluginChatState(
                name = "Side chat",
                model = PluginChatModelChoice("example-large", "Example Large"),
                messages = listOf(
                    PluginChatMessage("m1", "owner", "What do I cut?", "2026-12-28T10:00:00Z", "done"),
                    PluginChatMessage("m2", "model", "", "2026-12-28T10:00:05Z", "failed", "Provider rate limit reached."),
                ),
            )
            model.applyState(failedState)
            assertTrue(model.canAskDeleteOnBack)

            val retryLatch = CountDownLatch(1)
            var retryBody = ""
            life.pluginChat = { exchange ->
                paths += exchange.requestURI.path
                retryBody = exchange.requestBody.readBytes().decodeToString()
                exchange.answer(202)
                retryLatch.countDown()
            }
            assertTrue(model.tryAgain())
            assertTrue(retryLatch.await(5, TimeUnit.SECONDS))
            assertEquals("/plugin-chat/send", paths.last())
            assertEquals("What do I cut?", Json.parseToJsonElement(retryBody).jsonObject["text"]!!.jsonPrimitive.content)

            // Unavailable kept chat blocks send, still allows reading and deleting.
            model.applyState(
                failedState.copy(
                    unavailable = "This plugin is no longer installed. You can still read or delete this chat.",
                ),
            )
            assertFalse(model.send("New message"))
            assertTrue(model.canAskDeleteOnBack)

            val deleteLatch = CountDownLatch(1)
            life.pluginChat = { exchange ->
                paths += exchange.requestURI.path
                exchange.answer(202)
                deleteLatch.countDown()
            }
            model.delete()
            assertTrue(model.isDeleting)
            assertFalse(model.canAskDeleteOnBack)
            assertTrue(deleteLatch.await(5, TimeUnit.SECONDS))
            assertEquals("/plugin-chat/delete", paths.last())

            // Retrying deletion state.
            model.applyState(failedState.copy(deletion = "retrying"))
            assertTrue(model.isDeleting)
            assertTrue(model.isRetryingDelete)

            // Deletion finished -> empty chat.
            model.applyState(
                PluginChatState(
                    name = "Side chat",
                    model = PluginChatModelChoice("example-large", "Example Large"),
                    messages = emptyList(),
                    deletion = null,
                ),
            )
            assertFalse(model.isDeleting)
            assertTrue(model.isEmptyChat)
            assertFalse(model.canAskDeleteOnBack)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun placeholderAndForget() {
        assertEquals("Message Example", pluginChatPlaceholder("Example Large"))
        assertEquals("Message", pluginChatPlaceholder("   "))

        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ null }, scope, mainDispatcher = Dispatchers.Unconfined)
            model.applyState(PluginChatState(name = "Side chat"))
            model.draftText = "Temporary words"
            model.forget()
            assertNull(model.state)
            assertEquals("", model.draftText)
            assertNull(model.entryName)
        } finally {
            scope.cancel()
        }
    }
}
