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
                if (exchange.requestMethod == "POST") {
                    val body = exchange.requestBody.readBytes().decodeToString()
                    requests += exchange.requestURI.path to body
                    exchange.answer(202)
                    done.countDown()
                } else {
                    exchange.answer(
                        200,
                        """
                        {
                          "name": "Side chat",
                          "model": {"id": "example-large", "name": "Example Large"},
                          "models": [{"id": "example-large", "name": "Example Large"}],
                          "switches": {"continueConversation": false, "knowsSituation": true, "accessToLife": true},
                          "messages": [{"id": "uuid-1", "by": "owner", "text": "Hello there", "at": "2026-12-28T10:00:00Z", "ended": "done"}],
                          "isReplying": true,
                          "deletion": null,
                          "unavailable": null
                        }
                        """.trimIndent(),
                    )
                }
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
                if (exchange.requestMethod == "POST") {
                    paths += exchange.requestURI.path
                    retryBody = exchange.requestBody.readBytes().decodeToString()
                    exchange.answer(202)
                    retryLatch.countDown()
                } else {
                    exchange.answer(
                        200,
                        """
                        {
                          "name": "Side chat",
                          "model": {"id": "example-large", "name": "Example Large"},
                          "models": [{"id": "example-large", "name": "Example Large"}],
                          "switches": {"continueConversation": false, "knowsSituation": false, "accessToLife": false},
                          "messages": [
                            {"id": "m1", "by": "owner", "text": "What do I cut?", "at": "2026-12-28T10:00:00Z", "ended": "done"},
                            {"id": "m2", "by": "model", "text": "", "at": "2026-12-28T10:00:05Z", "ended": "failed", "why": "Provider rate limit reached."},
                            {"id": "retry-1", "by": "owner", "text": "What do I cut?", "at": "2026-12-28T10:00:10Z", "ended": "done"}
                          ],
                          "isReplying": true,
                          "deletion": null,
                          "unavailable": null
                        }
                        """.trimIndent(),
                    )
                }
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
                if (exchange.requestMethod == "POST") {
                    paths += exchange.requestURI.path
                    exchange.answer(202)
                    deleteLatch.countDown()
                } else {
                    exchange.answer(200, emptyStateJson(deletion = "deleting"))
                }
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
    fun pendingSendMatchesIdOnlyNotSameText() = runBlocking {
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ api }, scope, mainDispatcher = Dispatchers.Unconfined, newId = { "send-2" })
            val priorState = PluginChatState(
                name = "Side chat",
                model = PluginChatModelChoice("example-large", "Example Large"),
                messages = listOf(
                    PluginChatMessage("send-1", "owner", "Same words", "2026-12-28T10:00:00Z", "done"),
                    PluginChatMessage("reply-1", "model", "", "2026-12-28T10:00:05Z", "stopped"),
                ),
            )
            model.applyState(priorState)

            // Hold POST so we can test applyState with the old message having identical text.
            val postStarted = CountDownLatch(1)
            val releasePost = CountDownLatch(1)
            life.pluginChat = { exchange ->
                if (exchange.requestMethod == "POST") {
                    postStarted.countDown()
                    releasePost.await(5, TimeUnit.SECONDS)
                    exchange.answer(202)
                } else {
                    exchange.answer(
                        200,
                        """
                        {
                          "name": "Side chat",
                          "model": {"id": "example-large", "name": "Example Large"},
                          "models": [{"id": "example-large", "name": "Example Large"}],
                          "switches": {"continueConversation": false, "knowsSituation": false, "accessToLife": false},
                          "messages": [
                            {"id": "send-1", "by": "owner", "text": "Same words", "at": "2026-12-28T10:00:00Z", "ended": "done"},
                            {"id": "reply-1", "by": "model", "text": "", "at": "2026-12-28T10:00:05Z", "ended": "stopped"},
                            {"id": "send-2", "by": "owner", "text": "Same words", "at": "2026-12-28T10:00:10Z", "ended": "done"}
                          ],
                          "isReplying": false,
                          "deletion": null,
                          "unavailable": null
                        }
                        """.trimIndent(),
                    )
                }
            }

            assertTrue(model.tryAgain())
            assertTrue(postStarted.await(5, TimeUnit.SECONDS))
            // State containing only send-1 (same text, different id) must NOT clear pendingSend.
            model.applyState(priorState)
            assertEquals("send-2", model.pendingSend?.id)

            // Once send-2 itself arrives, pendingSend clears.
            releasePost.countDown()
            withTimeout(2_000L) {
                while (model.pendingSend != null) yield()
            }
            assertNull(model.error)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun unconfirmedSendAfter202ClearsPendingRestoresDraftAndShowsError() = runBlocking {
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ api }, scope, mainDispatcher = Dispatchers.Unconfined, newId = { "lost-1" })
            model.applyState(
                PluginChatState(
                    name = "Side chat",
                    model = PluginChatModelChoice("example-large", "Example Large"),
                ),
            )
            val rereadDone = CountDownLatch(1)
            life.pluginChat = { exchange ->
                if (exchange.requestMethod == "POST") {
                    exchange.answer(202)
                } else {
                    exchange.answer(200, emptyStateJson())
                    rereadDone.countDown()
                }
            }

            model.draftText = "Check this"
            assertTrue(model.send())
            assertTrue(rereadDone.await(5, TimeUnit.SECONDS))
            withTimeout(2_000L) {
                while (model.pendingSend != null || model.error == null) yield()
            }
            assertNull(model.pendingSend)
            assertEquals("Check this", model.draftText)
            assertEquals("Couldn't confirm the message. Try again.", model.error)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun sameWordsAfterALostAnswerKeepTheirId() = runBlocking {
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var made = 0
            val model = PluginChatModel({ api }, scope, mainDispatcher = Dispatchers.Unconfined, newId = { "send-${++made}" })
            val empty = PluginChatState(name = "Side chat", model = PluginChatModelChoice("example-large", "Example Large"))
            model.applyState(empty)
            life.pluginChat = { exchange -> exchange.answer(502, "gateway") }

            suspend fun sendAndLose(words: String) {
                model.draftText = words
                assertTrue(model.send())
                withTimeout(5_000L) { while (model.pendingSend != null) yield() }
            }
            sendAndLose("Check this")
            sendAndLose("Check this")
            assertEquals(1, made)
            sendAndLose("Something else")
            assertEquals(2, made)

            // It had arrived after all: the words leave the field instead of going twice.
            model.applyState(empty.copy(messages = listOf(PluginChatMessage("send-2", "owner", "Something else", "2026-12-28T10:00:00Z", "done"))))
            assertEquals("", model.draftText)
            assertNull(model.error)

            // The chat is deleted before its "deleting" state is seen: the same words start afresh.
            sendAndLose("Once more")
            assertEquals(3, made)
            model.applyState(empty)
            sendAndLose("Once more")
            assertEquals(4, made)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun deleteRereadsStateAndRecoversWhenAlreadyFinishedOrGone() = runBlocking {
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ api }, scope, mainDispatcher = Dispatchers.Unconfined)
            val withMessages = PluginChatState(
                name = "Side chat",
                model = PluginChatModelChoice("example-large", "Example Large"),
                messages = listOf(PluginChatMessage("m1", "owner", "Hi", "2026-12-28T10:00:00Z", "done")),
            )
            model.applyState(withMessages)

            // Another device already finished the delete: GET /plugin-chat returns empty chat.
            val emptyLatch = CountDownLatch(1)
            life.pluginChat = { exchange ->
                if (exchange.requestMethod == "POST") {
                    exchange.answer(202)
                } else {
                    exchange.answer(200, emptyStateJson())
                    emptyLatch.countDown()
                }
            }
            model.delete()
            assertTrue(emptyLatch.await(5, TimeUnit.SECONDS))
            withTimeout(2_000L) {
                while (model.isDeleting) yield()
            }
            assertFalse(model.isDeleting)
            assertTrue(model.isEmptyChat)
            assertFalse(model.isGone)

            // Plugin also removed: GET /plugin-chat returns 204 -> isGone = true so the page leaves.
            model.applyState(withMessages)
            val goneLatch = CountDownLatch(1)
            life.pluginChat = { exchange ->
                if (exchange.requestMethod == "POST") {
                    exchange.answer(202)
                } else {
                    exchange.answer(204)
                    goneLatch.countDown()
                }
            }
            model.delete()
            assertTrue(goneLatch.await(5, TimeUnit.SECONDS))
            withTimeout(2_000L) {
                while (!model.isGone) yield()
            }
            assertFalse(model.isDeleting)
            assertTrue(model.isGone)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun unavailableEmptyChatHidesSwitchesAndRecoversWhenFine() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ null }, scope, mainDispatcher = Dispatchers.Unconfined)
            model.applyState(
                PluginChatState(
                    name = "Side chat",
                    model = PluginChatModelChoice("example-large", "Example Large"),
                    unavailable = "Add the plugin key to start chatting.",
                ),
            )
            assertTrue(model.isEmptyChat)
            assertFalse(model.showsSwitches)

            model.applyState(
                PluginChatState(
                    name = "Side chat",
                    model = PluginChatModelChoice("example-large", "Example Large"),
                    unavailable = null,
                ),
            )
            assertTrue(model.isEmptyChat)
            assertTrue(model.showsSwitches)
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
