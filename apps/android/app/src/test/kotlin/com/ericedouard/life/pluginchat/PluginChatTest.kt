package com.ericedouard.life.pluginchat

import com.ericedouard.life.files.readPluginChatFile

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.LifeTokens
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.dictation.ComposerOwner
import com.ericedouard.life.dictation.Dictation
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.dictation.DictationRun
import com.ericedouard.life.files.FileAbout
import com.ericedouard.life.files.FileItem
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.thread.ComposerFieldRules
import com.ericedouard.life.PluginChatPage
import com.ericedouard.life.thread.stepLineText
import com.sun.net.httpserver.HttpExchange
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import mockwebserver3.SocketEffect
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MultipartBody
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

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
        assertTrue(initial.isApart)
        assertFalse(initial.copy(continueConversation = true).isApart)
        val withAccess = initial.withAccessToLife(true)
        assertFalse(withAccess.isApart)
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
        assertEquals("Message or hold to talk", PLUGIN_CHAT_PLACEHOLDER)

        val cacheDir = Files.createTempDirectory("plugin-chat-forget").toFile()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ null }, scope, cacheRoot = cacheDir, mainDispatcher = Dispatchers.Unconfined)
            model.applyState(PluginChatState(name = "Side chat"))
            model.draftText = "Temporary words"
            val f = File(File(cacheDir, PluginChatModel.PENDING_DIR).apply { mkdirs() }, "f1").apply { writeText("hello") }
            model.addPendingFiles(listOf(PluginChatModel.PendingFile("f1", "note.txt", "text/plain", f.length(), f)))
            assertEquals(1, model.pendingFiles.size)

            model.forget()
            assertNull(model.state)
            assertEquals("", model.draftText)
            assertTrue(model.pendingFiles.isEmpty())
            assertFalse(f.exists())
            assertNull(model.entryName)
        } finally {
            scope.cancel()
            cacheDir.deleteRecursively()
        }
    }

    @Test
    fun composerFieldRulesCoverSendQueueAndSlots() {
        // Empty idle field cannot send.
        assertFalse(
            ComposerFieldRules.canSend(
                words = "",
                hasFiles = false,
                allFilesReady = true,
                isBlocked = false,
                isDictating = false,
                isWritingDictation = false,
            ),
        )
        // Words or ready files enable Send.
        assertTrue(
            ComposerFieldRules.canSend(
                words = "Hello",
                hasFiles = false,
                allFilesReady = true,
                isBlocked = false,
                isDictating = false,
                isWritingDictation = false,
            ),
        )
        assertTrue(
            ComposerFieldRules.canSend(
                words = "",
                hasFiles = true,
                allFilesReady = true,
                isBlocked = false,
                isDictating = false,
                isWritingDictation = false,
            ),
        )
        // Uploading files or blocked send disables Send.
        assertFalse(
            ComposerFieldRules.canSend(
                words = "Hello",
                hasFiles = true,
                allFilesReady = false,
                isBlocked = false,
                isDictating = false,
                isWritingDictation = false,
            ),
        )
        assertFalse(
            ComposerFieldRules.canSend(
                words = "Hello",
                hasFiles = true,
                allFilesReady = true,
                isBlocked = true,
                isDictating = false,
                isWritingDictation = false,
            ),
        )
        // Dictating enables Send (tap Send finishes & sends); writing dictation disables Send.
        assertTrue(
            ComposerFieldRules.canSend(
                words = "",
                hasFiles = false,
                allFilesReady = true,
                isBlocked = false,
                isDictating = true,
                isWritingDictation = false,
            ),
        )
        assertFalse(
            ComposerFieldRules.canSend(
                words = "Hello",
                hasFiles = false,
                allFilesReady = true,
                isBlocked = false,
                isDictating = false,
                isWritingDictation = true,
            ),
        )
        // Queue only when allowed, stoppable, not dictating, not blocked, and ready.
        assertTrue(
            ComposerFieldRules.canQueue(
                allowQueue = true,
                canStop = true,
                isLiveVoice = false,
                isDictating = false,
                isBlocked = false,
                isWritingDictation = false,
                words = "Next",
                hasFiles = false,
                allFilesReady = true,
            ),
        )
        assertFalse(
            ComposerFieldRules.canQueue(
                allowQueue = false,
                canStop = true,
                isLiveVoice = false,
                isDictating = false,
                isBlocked = false,
                isWritingDictation = false,
                words = "Next",
                hasFiles = false,
                allFilesReady = true,
            ),
        )
        assertTrue(ComposerFieldRules.needsSendOrStop("", hasFiles = true, isDictating = false, canStop = false))
        assertFalse(ComposerFieldRules.needsSendOrStop("   ", hasFiles = false, isDictating = false, canStop = false))
    }

    @Test
    fun wireDecodesModelMetadataFilesAndStep() {
        val raw = """
            {
              "chat": {
                "name": "Side chat",
                "model": {
                  "id": "example/flash-1214:fastest",
                  "name": "Example 4 Flash",
                  "detail": "1214",
                  "variant": "Fastest",
                  "family": "example/flash-1214",
                  "takesPictures": true
                },
                "models": [
                  {
                    "id": "example/flash-1214",
                    "name": "Example 4 Flash",
                    "detail": "1214",
                    "family": "example/flash-1214",
                    "takesPictures": true
                  },
                  {
                    "id": "example/flash-1214:fastest",
                    "name": "Example 4 Flash",
                    "detail": "1214",
                    "variant": "Fastest",
                    "family": "example/flash-1214",
                    "takesPictures": true
                  },
                  {
                    "id": "example/text-preview",
                    "name": "Example Text",
                    "detail": "Preview",
                    "family": "example/text-preview",
                    "takesPictures": false
                  }
                ],
                "switches": {"continueConversation": false, "knowsSituation": true, "accessToLife": true},
                "messages": [
                  {
                    "id": "m1",
                    "by": "owner",
                    "text": "Check this quote.",
                    "at": "2026-12-29T10:00:00Z",
                    "ended": "done",
                    "files": [
                      {"id": "att_1", "name": "Quote.pdf", "type": "application/pdf", "size": 4200},
                      {"id": "att_2", "name": "Photo.jpg", "type": "image/jpeg", "size": 12000}
                    ]
                  }
                ],
                "isReplying": true,
                "step": {"verb": "Searching", "what": "your calendar"}
              }
            }
        """.trimIndent().replace("\n", "")

        val event = parsePluginChatStreamLine(raw) as PluginChatEvent.Chat
        val state = event.state
        assertEquals("Example 4 Flash", state.model.displayName)
        assertEquals("1214 · Fastest", state.model.pillDetail)
        assertEquals("Example 4 Flash, 1214, Fastest", state.model.spokenLabel)
        assertFalse(state.model.spokenLabel.contains("example/"))

        val families = groupModelFamilies(state.models)
        assertEquals(2, families.size)
        assertEquals("Example 4 Flash", families[0].name)
        assertEquals("1214", families[0].detail)
        assertTrue(families[0].takesPictures)
        assertTrue(families[0].hasVariants)
        assertEquals(listOf(null, "Fastest"), families[0].choices.map { it.cleanVariant })

        assertEquals("Example Text", families[1].name)
        assertEquals("Preview", families[1].detail)
        assertFalse(families[1].takesPictures)
        assertFalse(families[1].hasVariants)
        assertEquals("Example Text, Preview, No pictures", families[1].spokenLabel)

        assertEquals(2, state.messages.single().files.size)
        assertEquals("Quote.pdf", state.messages.single().files[0].name)
        assertTrue(state.messages.single().files[1].isImage)

        assertEquals("Searching your calendar", stepLineText(state.step?.verb, state.step?.what))
        assertEquals("Thinking…", stepLineText(null, null))
        assertEquals("Checking", stepLineText("Checking", ""))
    }

    @Test
    fun multipartSendAndRefusalRestoreWordsAndFiles() = runBlocking {
        val cacheDir = Files.createTempDirectory("plugin-chat-multipart").toFile()
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val pendingDir = File(cacheDir, PluginChatModel.PENDING_DIR).apply { mkdirs() }
            val pdfFile = File(pendingDir, "p1").apply { writeText("%PDF-1.4 sample") }
            val imgFile = File(pendingDir, "p2").apply { writeBytes(byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte())) }

            // Direct inspection of multipart body structure.
            val multipart = buildPluginChatSendRequestBody(
                id = "msg-1",
                text = "",
                model = "example/flash-1214",
                switches = PluginChatSwitches(continueConversation = false, knowsSituation = true, accessToLife = false),
                files = listOf(
                    PluginChatUploadFile("Quote.pdf", "application/pdf", pdfFile),
                    PluginChatUploadFile("Hill.jpg", "image/jpeg", imgFile),
                ),
            ) as MultipartBody
            assertEquals(3, multipart.parts.size)
            val wireDump = Buffer().also { multipart.writeTo(it) }.readUtf8()
            assertTrue(wireDump.contains("name=\"message\""))
            assertTrue(wireDump.contains("name=\"files\"; filename=\"Quote.pdf\""))
            assertTrue(wireDump.contains("Content-Type: application/pdf"))
            assertTrue(wireDump.contains("name=\"files\"; filename=\"Hill.jpg\""))
            assertTrue(wireDump.contains("Content-Type: image/jpeg"))

            val model = PluginChatModel({ api }, scope, cacheRoot = cacheDir, mainDispatcher = Dispatchers.Unconfined, newId = { "mp-1" })
            model.applyState(
                PluginChatState(
                    name = "Side chat",
                    model = PluginChatModelChoice("example/flash-1214", "Example 4 Flash", detail = "1214", family = "example/flash-1214", takesPictures = true),
                ),
            )
            // Re-create files because init wiped cacheDir.
            pendingDir.mkdirs()
            pdfFile.writeText("%PDF-1.4 sample")
            model.addPendingFiles(listOf(PluginChatModel.PendingFile("p1", "Quote.pdf", "application/pdf", pdfFile.length(), pdfFile)))
            model.draftText = "Summarize this"

            // 1. 400 refusal restores words AND files with server sentence.
            val refusalLatch = CountDownLatch(1)
            var capturedContentType = ""
            life.pluginChat = { exchange ->
                capturedContentType = exchange.requestHeaders.getFirst("content-type").orEmpty()
                exchange.answer(400, "This PDF has no readable text.", "text/plain")
                refusalLatch.countDown()
            }
            assertTrue(model.send())
            // Double tap while in flight sends once.
            assertFalse(model.send())
            assertTrue(refusalLatch.await(5, TimeUnit.SECONDS))
            withTimeout(2_000L) { while (model.error == null) yield() }
            assertTrue(capturedContentType.startsWith("multipart/form-data"))
            assertEquals("This PDF has no readable text.", model.error)
            assertEquals("Summarize this", model.draftText)
            assertEquals(1, model.pendingFiles.size)
            assertTrue(pdfFile.exists())

            // 2. Successful send (even with empty words and a file) clears draft and deletes temp file.
            model.draftText = ""
            val okLatch = CountDownLatch(1)
            life.pluginChat = { exchange ->
                if (exchange.requestMethod == "POST") {
                    exchange.answer(202)
                    okLatch.countDown()
                } else {
                    exchange.answer(
                        200,
                        """
                        {
                          "name": "Side chat",
                          "model": {"id": "example/flash-1214", "name": "Example 4 Flash", "detail": "1214", "family": "example/flash-1214", "takesPictures": true},
                          "models": [],
                          "switches": {"continueConversation": false, "knowsSituation": false, "accessToLife": false},
                          "messages": [{"id": "mp-1", "by": "owner", "text": "", "at": "2026-12-29T10:00:00Z", "ended": "done", "files": [{"id": "att_1", "name": "Quote.pdf", "type": "application/pdf", "size": 15}]}],
                          "isReplying": true
                        }
                        """.trimIndent(),
                    )
                }
            }
            assertTrue(model.send())
            assertTrue(okLatch.await(5, TimeUnit.SECONDS))
            withTimeout(2_000L) { while (model.pendingSend != null) yield() }
            assertTrue(model.pendingFiles.isEmpty())
            assertFalse(pdfFile.exists())
        } finally {
            scope.cancel()
            cacheDir.deleteRecursively()
        }
    }

    @Test
    fun tryAgainOnMessageWithFilesSendsAgainWithoutReuploading() = runBlocking {
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ api }, scope, mainDispatcher = Dispatchers.Unconfined, newId = { "again-2" })
            model.applyState(
                PluginChatState(
                    name = "Side chat",
                    model = PluginChatModelChoice("example/flash-1214", "Example 4 Flash", family = "example/flash-1214"),
                    messages = listOf(
                        PluginChatMessage(
                            id = "m-with-file",
                            by = "owner",
                            text = "What does this say?",
                            at = "2026-12-29T10:00:00Z",
                            ended = "done",
                            files = listOf(PluginChatFile("att_1", "Quote.pdf", "application/pdf", 1200)),
                        ),
                        PluginChatMessage("m-fail", "model", "", "2026-12-29T10:00:05Z", "failed", "Timed out."),
                    ),
                ),
            )
            var sentContentType = ""
            var sentBody = ""
            val latch = CountDownLatch(1)
            life.pluginChat = { exchange ->
                if (exchange.requestMethod == "POST") {
                    sentContentType = exchange.requestHeaders.getFirst("content-type").orEmpty()
                    sentBody = exchange.requestBody.readBytes().decodeToString()
                    exchange.answer(202)
                    latch.countDown()
                } else {
                    exchange.answer(200, emptyStateJson())
                }
            }
            assertTrue(model.tryAgain())
            assertTrue(latch.await(5, TimeUnit.SECONDS))
            assertTrue(sentContentType.startsWith("application/json"))
            val parsed = Json.parseToJsonElement(sentBody).jsonObject
            assertEquals("again-2", parsed["id"]!!.jsonPrimitive.content)
            assertEquals("m-with-file", parsed["again"]!!.jsonPrimitive.content)
            assertEquals("What does this say?", parsed["text"]!!.jsonPrimitive.content)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun pictureWaitingWithNoPicturesModelBlocksSendWithoutLosingDraft() {
        val cacheDir = Files.createTempDirectory("plugin-chat-nopics").toFile()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ null }, scope, cacheRoot = cacheDir, mainDispatcher = Dispatchers.Unconfined)
            val withPics = PluginChatModelChoice("example/flash", "Example 4 Flash", family = "example/flash", takesPictures = true)
            val noPics = PluginChatModelChoice("example/text", "Example Text", family = "example/text", takesPictures = false)
            model.applyState(PluginChatState(name = "Side chat", model = withPics, models = listOf(withPics, noPics)))

            val dir = File(cacheDir, PluginChatModel.PENDING_DIR).apply { mkdirs() }
            val photo = File(dir, "img1").apply { writeBytes(byteArrayOf(1, 2, 3)) }
            model.addPendingFiles(listOf(PluginChatModel.PendingFile("img1", "Photo.jpg", "image/jpeg", 3, photo)))
            model.draftText = "Look at this"
            assertNull(model.pictureConflictReason)
            assertFalse(model.isSendBlocked)

            // Switch to model without pictures -> Send is off with reason, words and picture stay intact.
            model.selectModel(noPics)
            assertNotNull(model.pictureConflictReason)
            assertTrue(model.pictureConflictReason!!.contains("Example Text"))
            assertTrue(model.isSendBlocked)
            assertFalse(model.send())
            assertEquals("Look at this", model.draftText)
            assertEquals(1, model.pendingFiles.size)

            // Switch back -> unblocked immediately, nothing lost.
            model.selectModel(withPics)
            assertNull(model.pictureConflictReason)
            assertFalse(model.isSendBlocked)
        } finally {
            scope.cancel()
            cacheDir.deleteRecursively()
        }
    }

    @Test
    fun readPluginChatFileDownloadsAndRejectsBadIds() = runBlocking {
        val api = api()
        val tempDir = Files.createTempDirectory("plugin-chat-download").toFile()
        try {
            life.pluginChat = { exchange ->
                if (exchange.requestURI.path == "/plugin-chat/files/att_99") {
                    exchange.answer(200, "pdf-bytes", "application/pdf")
                } else {
                    exchange.answer(404)
                }
            }
            val dest = File(tempDir, "out.pdf")
            api.readPluginChatFile("att_99", dest)
            assertEquals("pdf-bytes", dest.readText())

            var rejected = false
            try {
                api.readPluginChatFile("../secret", File(tempDir, "bad"))
            } catch (_: LifeError.Failed) {
                rejected = true
            }
            assertTrue(rejected)
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun ephemeralFilesClearedOnCloseAndRestart() {
        val cacheDir = Files.createTempDirectory("plugin-chat-ephemeral").toFile()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ null }, scope, cacheRoot = cacheDir, mainDispatcher = Dispatchers.Unconfined)
            val pendingDir = File(cacheDir, PluginChatModel.PENDING_DIR).apply { mkdirs() }
            val previewDir = File(cacheDir, PluginChatModel.PREVIEW_DIR).apply { mkdirs() }
            val p1 = File(pendingDir, "f1").apply { writeText("pending") }
            val v1 = File(previewDir, "att_1").apply { writeText("preview") }
            model.addPendingFiles(listOf(PluginChatModel.PendingFile("f1", "a.txt", "text/plain", p1.length(), p1)))

            model.onPageClosed()
            assertTrue(model.pendingFiles.isEmpty())
            assertFalse(p1.exists())
            assertFalse(v1.exists())

            // Simulate leftover files after crash/restart: a new model wipes them on init.
            pendingDir.mkdirs()
            previewDir.mkdirs()
            val stalePending = File(pendingDir, "stale").apply { writeText("leftover") }
            val stalePreview = File(previewDir, "stale").apply { writeText("leftover") }
            PluginChatModel({ null }, scope, cacheRoot = cacheDir, mainDispatcher = Dispatchers.Unconfined)
            assertFalse(stalePending.exists())
            assertFalse(stalePreview.exists())
        } finally {
            scope.cancel()
            cacheDir.deleteRecursively()
        }
    }

    @Test
    fun pluginChatDictationOwnerKeepsNoRecoveryAndStopsOnLeave() = runBlocking {
        assertFalse(ComposerOwner.PluginChat.keepsDictationRecovery)
        assertTrue(ComposerOwner.Thread.keepsDictationRecovery)
        assertFalse(ComposerOwner.Thread.continuesComposer(ComposerOwner.PluginChat))
        assertFalse(ComposerOwner.PluginChat.continuesComposer(ComposerOwner.Thread))
        assertTrue(ComposerOwner.PluginChat.continuesComposer(ComposerOwner.PluginChat))

        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        var finishCalls = 0
        try {
            val dictation = Dictation(
                scope = scope,
                begin = {
                    DictationRun(
                        level = { 0f },
                        finish = {
                            finishCalls++
                            ByteArray(0)
                        },
                    )
                },
                transcribe = { Dictation.Written("hello") },
                isPermissionRefused = { false },
            )
            val host = DictationHost(dictation, scope)
            host.focus(ComposerOwner.Thread, recoveryTarget = "thread", destination = "thread")
            assertTrue(dictation.keepsRecovery)

            host.focus(ComposerOwner.PluginChat, recoveryTarget = PLUGIN_CHAT_DICTATION_TARGET, destination = PLUGIN_CHAT_DICTATION_TARGET)
            assertFalse(dictation.keepsRecovery)
            assertEquals(ComposerOwner.PluginChat, host.owner)

            dictation.start()
            assertEquals(Dictation.Phase.Listening, dictation.state.value.phase)

            host.leave(ComposerOwner.PluginChat)
            assertEquals(Dictation.Phase.Rest, dictation.state.value.phase)
            assertEquals(ComposerOwner.Thread, host.owner)
            assertTrue(dictation.keepsRecovery)
            assertTrue(finishCalls >= 1)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun decodesServerPluginChatWireFixture() {
        val raw = File("../../../fixtures/wire/life/plugin_chat.json").readText()
        val state = LifeAPI.json.decodeFromString<PluginChatState>(raw)
        assertEquals("Side chat", state.name)
        assertEquals("acme/example-70b-preview:nitro", state.model.id)
        assertEquals("Example 70B", state.model.displayName)
        assertEquals("Preview", state.model.cleanDetail)
        assertEquals("Fastest", state.model.cleanVariant)
        assertTrue(state.model.takesPictures)
        assertEquals(2, state.models.size)

        val families = groupModelFamilies(state.models)
        assertEquals(1, families.size)
        assertTrue(families[0].takesPictures)
        assertTrue(families[0].hasVariants)
        assertEquals(listOf("Fastest", "Cheapest"), families[0].choices.map { it.cleanVariant })

        assertEquals(2, state.messages.size)
        assertEquals(1, state.messages[0].files.size)
        assertEquals("att-1", state.messages[0].files[0].id)
        assertEquals("photo.png", state.messages[0].files[0].name)
        assertEquals("image/png", state.messages[0].files[0].type)
        assertEquals(12L, state.messages[0].files[0].size)
        assertTrue(state.isReplying)
        assertEquals("Checking your list", stepLineText(state.step?.verb, state.step?.what))
        assertEquals(PluginChatBudget(0.75f, "$7.50 left"), state.budget)
        assertNull("a host that doesn't say", LifeAPI.json.decodeFromString<PluginChatState>(emptyStateJson()).budget)
        assertNull(state.deletion)
        assertNull(state.unavailable)
    }

    @Test
    fun blankModelNameNeverFallsBackToRawId() {
        val blank = PluginChatModelChoice(id = "acme/secret-model-123", name = "   ", family = "acme/secret-model-123")
        assertEquals("Model", blank.displayName)
        assertEquals("Model", blank.spokenLabel)
        assertFalse(blank.displayName.contains("acme/"))
        assertFalse(blank.spokenLabel.contains("secret-model"))
    }

    @Test
    fun multipartEncodesQuotesLineBreakAndNonLatinFilename() {
        val dir = Files.createTempDirectory("plugin-chat-filename").toFile()
        try {
            val file = File(dir, "sample").apply { writeText("hello") }
            val trickyName = "Quote \"draft\"\n日本語.pdf"
            val body = buildPluginChatSendRequestBody(
                id = "m-name",
                text = "Read this",
                model = "example/flash",
                switches = PluginChatSwitches(),
                files = listOf(PluginChatUploadFile(trickyName, "application/pdf", file)),
            ) as MultipartBody
            val wire = Buffer().also { body.writeTo(it) }.readUtf8()
            val headerSection = wire.substringBefore("\r\n\r\nhello")
            // OkHttp escapes quotes and newlines inside Content-Disposition so no raw LF breaks the header.
            assertTrue(headerSection.contains("name=\"files\"; filename=\"Quote %22draft%22%0A日本語.pdf\""))
            assertTrue(wire.contains("\r\n\r\nhello\r\n"))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun leavingPageKeepsInFlightUploadFilesUntilSettledAndTabbedPagesNotifiesAllExits() = runBlocking {
        val removed = mutableListOf<com.ericedouard.life.shell.Page>()
        val pages = TabbedPages(onPageRemoved = { removed += it })
        pages.open(PluginChatPage)
        pages.back()
        assertEquals(listOf(PluginChatPage), removed)

        removed.clear()
        pages.open(PluginChatPage)
        pages.closeAll(Tab.Life)
        assertEquals(listOf(PluginChatPage), removed)

        removed.clear()
        pages.open(PluginChatPage)
        pages.closeAll()
        assertEquals(listOf(PluginChatPage), removed)

        val cacheDir = Files.createTempDirectory("plugin-chat-leave-inflight").toFile()
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ api }, scope, cacheRoot = cacheDir, mainDispatcher = Dispatchers.Unconfined, newId = { "leave-1" })
            model.applyState(PluginChatState(name = "Side chat", model = PluginChatModelChoice("example/flash", "Example 4 Flash")))
            val dir = File(cacheDir, PluginChatModel.PENDING_DIR).apply { mkdirs() }
            val inFlightFile = File(dir, "f-in").apply { writeText("uploading-bytes") }
            val waitingFile = File(dir, "f-wait").apply { writeText("waiting-bytes") }
            model.addPendingFiles(listOf(PluginChatModel.PendingFile("f-in", "doc.pdf", "application/pdf", inFlightFile.length(), inFlightFile)))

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
                          "model": {"id": "example/flash", "name": "Example 4 Flash"},
                          "models": [],
                          "switches": {"continueConversation": false, "knowsSituation": false, "accessToLife": false},
                          "messages": [{"id": "leave-1", "by": "owner", "text": "Sent", "at": "2026-12-29T10:00:00Z", "ended": "done"}],
                          "isReplying": false
                        }
                        """.trimIndent(),
                    )
                }
            }

            model.draftText = "Sent"
            assertTrue(model.send())
            assertTrue(model.canStop)
            assertEquals(inFlightFile, model.pendingSend?.localFiles?.get("f-in"))
            assertTrue(postStarted.await(5, TimeUnit.SECONDS))

            // Add another waiting file, then close the page while the upload is still in flight.
            model.addPendingFiles(listOf(PluginChatModel.PendingFile("f-wait", "other.txt", "text/plain", waitingFile.length(), waitingFile)))
            model.onPageClosed()
            assertFalse(waitingFile.exists())
            assertTrue("in-flight upload file must stay until send settles", inFlightFile.exists())

            releasePost.countDown()
            withTimeout(2_000L) { while (model.pendingSend != null) yield() }
            assertFalse("in-flight upload file must be deleted once settled", inFlightFile.exists())
        } finally {
            scope.cancel()
            cacheDir.deleteRecursively()
        }
    }

    @Test
    fun stopDuringUploadCancelsRestoresDraftAndKeepsIdOnUnknownAcceptance() = runBlocking {
        val cacheDir = Files.createTempDirectory("plugin-chat-stop-upload").toFile()
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var made = 0
            val model = PluginChatModel({ api }, scope, cacheRoot = cacheDir, mainDispatcher = Dispatchers.Unconfined, newId = { "up-${++made}" })
            val empty = PluginChatState(name = "Side chat", model = PluginChatModelChoice("example/flash", "Example 4 Flash"))
            model.applyState(empty)

            val dir = File(cacheDir, PluginChatModel.PENDING_DIR).apply { mkdirs() }
            val pdf = File(dir, "f1").apply { writeText("pdf-data") }
            model.addPendingFiles(listOf(PluginChatModel.PendingFile("f1", "Quote.pdf", "application/pdf", pdf.length(), pdf)))
            model.draftText = "Read this"

            val postStarted = CountDownLatch(1)
            val holdPost = CountDownLatch(1)
            life.pluginChat = { exchange ->
                if (exchange.requestMethod == "POST") {
                    postStarted.countDown()
                    holdPost.await(5, TimeUnit.SECONDS)
                    exchange.answer(202)
                } else {
                    // Computer did NOT accept it.
                    exchange.answer(200, emptyStateJson())
                }
            }

            assertTrue(model.send())
            assertTrue(model.canStop)
            assertTrue(postStarted.await(5, TimeUnit.SECONDS))

            model.stop()
            withTimeout(2_000L) { while (model.pendingSend != null || model.isStopping) yield() }
            holdPost.countDown()

            assertEquals("Read this", model.draftText)
            assertEquals(1, model.pendingFiles.size)
            assertTrue(pdf.exists())

            // Re-sending the same words and file reuses id `up-1` (never a second send under a new id).
            val secondPost = CountDownLatch(1)
            life.pluginChat = { exchange ->
                if (exchange.requestMethod == "POST") {
                    exchange.answer(202)
                    secondPost.countDown()
                } else {
                    exchange.answer(
                        200,
                        """
                        {
                          "name": "Side chat",
                          "model": {"id": "example/flash", "name": "Example 4 Flash"},
                          "models": [],
                          "switches": {"continueConversation": false, "knowsSituation": false, "accessToLife": false},
                          "messages": [{"id": "up-1", "by": "owner", "text": "Read this", "at": "2026-12-29T10:00:00Z", "ended": "done"}],
                          "isReplying": false
                        }
                        """.trimIndent(),
                    )
                }
            }
            assertTrue(model.send())
            assertTrue(secondPost.await(5, TimeUnit.SECONDS))
            assertEquals(1, made)
        } finally {
            scope.cancel()
            cacheDir.deleteRecursively()
        }
    }

    @Test
    fun stopDuringSlowUploadCutsHttpRequestAndRestoresOnce() = runBlocking {
        val cacheDir = Files.createTempDirectory("plugin-chat-slow-upload").toFile()
        val server = MockWebServer()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val firstSendSeen = CountDownLatch(1)
        val stateReads = Collections.synchronizedList(mutableListOf<String>())
        val sendRequests = Collections.synchronizedList(mutableListOf<String>())
        var allowSecondSend = false

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.url.encodedPath
                return when {
                    path == "/plugin-chat/send" && !allowSecondSend -> {
                        sendRequests += "first"
                        firstSendSeen.countDown()
                        // Hold the response indefinitely so only OkHttp call.cancel() ends the HTTP request.
                        MockResponse.Builder()
                            .onResponseStart(SocketEffect.Stall)
                            .build()
                    }
                    path == "/plugin-chat/send" && allowSecondSend -> {
                        sendRequests += request.body?.utf8().orEmpty()
                        MockResponse(code = 202)
                    }
                    path == "/plugin-chat" -> {
                        stateReads += path
                        val body = if (!allowSecondSend) {
                            emptyStateJson()
                        } else {
                            """
                            {
                              "name": "Side chat",
                              "model": {"id": "example/flash", "name": "Example 4 Flash"},
                              "models": [],
                              "switches": {"continueConversation": false, "knowsSituation": false, "accessToLife": false},
                              "messages": [{"id": "slow-1", "by": "owner", "text": "Slow upload", "at": "2026-12-29T10:00:00Z", "ended": "done"}],
                              "isReplying": false
                            }
                            """.trimIndent()
                        }
                        MockResponse.Builder()
                            .code(200)
                            .addHeader("content-type", "application/json")
                            .body(body)
                            .build()
                    }
                    else -> MockResponse(code = 404)
                }
            }
        }
        server.start()
        try {
            val origin = server.url("").toString().removeSuffix("/")
            val creds = LifeCredentials(
                endpoint = LifeEndpoint(
                    origin = origin,
                    clientId = "c1",
                    tokenEndpoint = "$origin/token",
                    resource = "$origin/mcp",
                ),
                tokens = LifeTokens(
                    access = "tok-1",
                    refresh = "ref-1",
                    expiresAt = System.currentTimeMillis() + 3_600_000L,
                ),
                pairingId = "pair-slow",
            )
            val api = LifeAPI(MCPClient(FakeLife.Memory(creds)), creds.pairingId)
            var made = 0
            val model = PluginChatModel({ api }, scope, cacheRoot = cacheDir, mainDispatcher = Dispatchers.Unconfined, newId = { "slow-${++made}" })
            model.applyState(PluginChatState(name = "Side chat", model = PluginChatModelChoice("example/flash", "Example 4 Flash")))

            val dir = File(cacheDir, PluginChatModel.PENDING_DIR).apply { mkdirs() }
            val pdf = File(dir, "f-slow").apply { writeBytes(ByteArray(32 * 1024) { 0x41 }) }
            model.addPendingFiles(listOf(PluginChatModel.PendingFile("f-slow", "Big.pdf", "application/pdf", pdf.length(), pdf)))
            model.draftText = "Slow upload"

            assertTrue(model.send())
            assertTrue(firstSendSeen.await(5, TimeUnit.SECONDS))

            // Stop cancels the OkHttp call (unblocking the stalled response), joins the send job, then reads state.
            model.stop()
            withTimeout(5_000L) { while (model.pendingSend != null || model.isStopping) yield() }

            assertEquals(1, stateReads.size)
            assertEquals("Slow upload", model.draftText)
            assertEquals(1, model.pendingFiles.size)
            assertTrue(pdf.exists())

            // Re-sending sends once under the same id `slow-1`.
            allowSecondSend = true
            assertTrue(model.send())
            withTimeout(5_000L) { while (model.pendingSend != null) yield() }
            assertEquals(1, made)
            assertTrue(sendRequests.last().contains("\"id\":\"slow-1\""))
            assertFalse(pdf.exists())
        } finally {
            scope.cancel()
            server.close()
            cacheDir.deleteRecursively()
        }
    }

    @Test
    fun stopWhenServerAlreadyAcceptedStopsReplyAndKeepsNewWords() = runBlocking {
        val cacheDir = Files.createTempDirectory("plugin-chat-stop-accepted").toFile()
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ api }, scope, cacheRoot = cacheDir, mainDispatcher = Dispatchers.Unconfined, newId = { "acc-1" })
            val base = PluginChatState(name = "Side chat", model = PluginChatModelChoice("example/flash", "Example 4 Flash"))
            model.applyState(base)

            val dir = File(cacheDir, PluginChatModel.PENDING_DIR).apply { mkdirs() }
            val pdf = File(dir, "f-acc").apply { writeText("pdf") }
            model.addPendingFiles(listOf(PluginChatModel.PendingFile("f-acc", "Quote.pdf", "application/pdf", pdf.length(), pdf)))
            model.draftText = "Original words"

            val postStarted = CountDownLatch(1)
            val stopCalled = CountDownLatch(1)
            life.pluginChat = { exchange ->
                when (exchange.requestURI.path) {
                    "/plugin-chat/send" -> {
                        postStarted.countDown()
                        Thread.sleep(2_000)
                        exchange.answer(202)
                    }
                    "/plugin-chat" -> exchange.answer(502, "gateway")
                    "/plugin-chat/stop" -> {
                        stopCalled.countDown()
                        exchange.answer(202)
                    }
                    else -> exchange.answer(404)
                }
            }

            assertTrue(model.send())
            assertTrue(postStarted.await(5, TimeUnit.SECONDS))

            // Stop while acceptance is unknown (GET /plugin-chat fails 502) -> draft restored.
            model.stop()
            withTimeout(5_000L) { while (model.pendingSend != null || model.isStopping) yield() }
            assertEquals("Original words", model.draftText)
            assertEquals(1, model.pendingFiles.size)

            // Owner writes something else meanwhile, then a state update arrives showing the server DID accept `acc-1` and is replying.
            model.draftText = "Something new"
            model.applyState(
                base.copy(
                    messages = listOf(PluginChatMessage("acc-1", "owner", "Original words", "2026-12-29T10:00:00Z", "done")),
                    isReplying = true,
                ),
            )
            assertEquals("Something new", model.draftText)
            // The file is in the chat now: kept here it would go twice.
            assertTrue(model.pendingFiles.isEmpty())
            assertTrue(stopCalled.await(5, TimeUnit.SECONDS))
        } finally {
            scope.cancel()
            cacheDir.deleteRecursively()
        }
    }

    /** The computer says replying while it still reads the files: that alone is no proof the message arrived. */
    @Test
    fun stopWhileComputerStillReadsFilesGivesEverythingBackAndALateArrivalIsStopped() = runBlocking {
        val cacheDir = Files.createTempDirectory("plugin-chat-stop-reading").toFile()
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ api }, scope, cacheRoot = cacheDir, mainDispatcher = Dispatchers.Unconfined, newId = { "read-1" })
            val base = PluginChatState(name = "Side chat", model = PluginChatModelChoice("example/flash", "Example 4 Flash"))
            model.applyState(base)
            val dir = File(cacheDir, PluginChatModel.PENDING_DIR).apply { mkdirs() }
            val pdf = File(dir, "f-read").apply { writeText("pdf") }
            model.addPendingFiles(listOf(PluginChatModel.PendingFile("f-read", "Quote.pdf", "application/pdf", pdf.length(), pdf)))
            model.draftText = "First words"

            val postStarted = CountDownLatch(1)
            val stops = AtomicInteger()
            life.pluginChat = { exchange ->
                when (exchange.requestURI.path) {
                    "/plugin-chat/send" -> {
                        postStarted.countDown()
                        Thread.sleep(2_000)
                        exchange.answer(202)
                    }
                    "/plugin-chat" -> exchange.answer(
                        200,
                        """{"name":"Side chat","model":{"id":"example/flash","name":"Example 4 Flash"},"models":[],"switches":{"continueConversation":false,"knowsSituation":true,"accessToLife":false},"messages":[],"isReplying":true}""",
                    )
                    "/plugin-chat/stop" -> {
                        stops.incrementAndGet()
                        exchange.answer(202)
                    }
                    else -> exchange.answer(404)
                }
            }

            assertTrue(model.send())
            assertTrue(postStarted.await(5, TimeUnit.SECONDS))
            model.applyState(base.copy(isReplying = true))
            assertTrue("the file is still being sent", pdf.exists())
            model.draftText = "Next words"

            model.stop()
            withTimeout(5_000L) { while (model.pendingSend != null) yield() }
            assertEquals("First words\nNext words", model.draftText)
            assertEquals(listOf("f-read"), model.pendingFiles.map { it.id })
            assertTrue(pdf.exists())
            assertEquals(1, stops.get())

            model.applyState(base.copy(isReplying = false))
            model.applyState(
                base.copy(
                    messages = listOf(PluginChatMessage("read-1", "owner", "First words", "2026-12-29T10:00:00Z", "done")),
                    isReplying = true,
                ),
            )
            assertEquals("Next words", model.draftText)
            assertTrue(model.pendingFiles.isEmpty())
            assertFalse(pdf.exists())
            withTimeout(5_000L) { while (stops.get() < 2) yield() }
        } finally {
            scope.cancel()
            cacheDir.deleteRecursively()
        }
    }

    /** Runs one send whose request, stop and state read answer only as [answers] says. */
    private fun whileSending(
        words: String,
        answers: Map<String, (HttpExchange) -> Unit>,
        check: suspend (PluginChatModel, PluginChatState) -> Unit,
    ) = runBlocking {
        val cacheDir = Files.createTempDirectory("plugin-chat-sending").toFile()
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ api }, scope, cacheRoot = cacheDir, mainDispatcher = Dispatchers.Unconfined, newId = { "one-1" })
            val base = PluginChatState(name = "Side chat", model = PluginChatModelChoice("example/flash", "Example 4 Flash"))
            model.applyState(base)
            val posted = CountDownLatch(1)
            life.pluginChat = { exchange ->
                val path = exchange.requestURI.path
                if (path == "/plugin-chat/send") posted.countDown()
                answers[path]?.invoke(exchange) ?: exchange.answer(404)
            }
            model.draftText = words
            assertTrue(model.send())
            assertTrue(posted.await(5, TimeUnit.SECONDS))
            val arrived = PluginChatMessage("one-1", "owner", words, "2026-12-29T10:00:00Z", "done")
            check(model, base.copy(messages = listOf(arrived), isReplying = true))
        } finally {
            scope.cancel()
            cacheDir.deleteRecursively()
        }
    }

    @Test
    fun stopOnADeadConnectionGivesWordsBackWithoutWaitingForIt() {
        val silent = CountDownLatch(1)
        val hang = { _: HttpExchange -> silent.await(20, TimeUnit.SECONDS); Unit }
        try {
            whileSending("First words", mapOf("/plugin-chat/send" to hang, "/plugin-chat/stop" to hang, "/plugin-chat" to hang)) { model, _ ->
                model.stop()
                withTimeout(5_000L) { while (model.pendingSend != null) delay(20) }
                assertEquals("First words", model.draftText)
                assertFalse(model.isStopping)
            }
        } finally {
            silent.countDown()
        }
    }

    @Test
    fun stopJustAfterASendWasAcceptedIsNotHeldByADeadStateRead() {
        val silent = CountDownLatch(1)
        val reading = CountDownLatch(1)
        val hang = { _: HttpExchange -> reading.countDown(); silent.await(20, TimeUnit.SECONDS); Unit }
        val accept = { exchange: HttpExchange -> exchange.answer(202) }
        try {
            whileSending("First words", mapOf("/plugin-chat/send" to accept, "/plugin-chat/stop" to accept, "/plugin-chat" to hang)) { model, _ ->
                assertTrue(reading.await(5, TimeUnit.SECONDS))
                model.stop()
                withTimeout(5_000L) { while (model.pendingSend != null) delay(20) }
                assertEquals("First words", model.draftText)
                assertFalse(model.isStopping)
            }
        } finally {
            silent.countDown()
        }
    }

    @Test
    fun aMessageSeenInTheChatIsSettledEvenIfItsRequestThenFails() {
        val seen = CountDownLatch(1)
        val send = { exchange: HttpExchange -> seen.await(5, TimeUnit.SECONDS); exchange.answer(502, "gateway") }
        whileSending("First words", mapOf("/plugin-chat/send" to send)) { model, arrived ->
            // The same words written again while it was sent are new ones.
            model.draftText = "First words"
            model.applyState(arrived)
            seen.countDown()
            delay(700)
            assertEquals("First words", model.draftText)
            assertEquals(null, model.error)
            assertEquals(null, model.pendingSend)
        }
    }

    @Test
    fun aMessageThatArrivesWhileStoppingIsStoppedAndLeavesStopUsable() {
        val stops = AtomicInteger()
        val arrivedSeen = CountDownLatch(1)
        val late = { exchange: HttpExchange -> arrivedSeen.await(5, TimeUnit.SECONDS); exchange.answer(502, "gateway") }
        val stop = { exchange: HttpExchange ->
            if (stops.incrementAndGet() == 1) late(exchange) else exchange.answer(202)
        }
        whileSending("First words", mapOf("/plugin-chat/send" to late, "/plugin-chat/stop" to stop, "/plugin-chat" to late)) { model, arrived ->
            model.stop()
            withTimeout(5_000L) { while (stops.get() < 1) delay(10) }
            model.applyState(arrived)
            withTimeout(5_000L) { while (stops.get() < 2) delay(10) }
            arrivedSeen.countDown()
            model.applyState(arrived.copy(isReplying = false))
            assertFalse(model.isStopping)
            delay(300)
            assertEquals("", model.draftText)
            assertFalse(model.isStopping)
        }
    }

    @Test
    fun addFilesAfterPageClosedDeletesCopyWithoutAttaching() {
        val cacheDir = Files.createTempDirectory("plugin-chat-add-closed").toFile()
        val intakeDir = Files.createTempDirectory("plugin-chat-intake").toFile()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ null }, scope, cacheRoot = cacheDir, mainDispatcher = Dispatchers.Unconfined)
            val itemFolder = File(intakeDir, "0000000000000-0000").apply { mkdirs() }
            val item = FileItem(itemFolder).apply {
                bytes.writeText("copied-bytes")
                write(FileAbout(name = "Late.pdf", type = "application/pdf"))
            }

            model.onPageClosed()
            assertTrue(model.addFiles(listOf(item)))
            assertTrue(model.pendingFiles.isEmpty())
            assertFalse(itemFolder.exists())
        } finally {
            scope.cancel()
            cacheDir.deleteRecursively()
            intakeDir.deleteRecursively()
        }
    }

    @Test
    fun stopStateReadDoesNotOverwriteDeleteInProgress() = runBlocking {
        val api = api()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PluginChatModel({ api }, scope, mainDispatcher = Dispatchers.Unconfined, newId = { "del-race-1" })
            val base = PluginChatState(
                name = "Side chat",
                model = PluginChatModelChoice("example/flash", "Example 4 Flash"),
                messages = listOf(PluginChatMessage("m0", "owner", "Earlier", "2026-12-29T10:00:00Z", "done")),
            )
            model.applyState(base)

            val postStarted = CountDownLatch(1)
            val rereadStarted = CountDownLatch(1)
            val releaseReread = CountDownLatch(1)
            val deletePosted = CountDownLatch(1)
            life.pluginChat = { exchange ->
                when (exchange.requestURI.path) {
                    "/plugin-chat/send" -> {
                        postStarted.countDown()
                        Thread.sleep(2_000)
                        exchange.answer(202)
                    }
                    "/plugin-chat" -> {
                        if (rereadStarted.count > 0) {
                            rereadStarted.countDown()
                            releaseReread.await(5, TimeUnit.SECONDS)
                            exchange.answer(200, emptyStateJson())
                        } else {
                            exchange.answer(200, emptyStateJson(deletion = "deleting"))
                        }
                    }
                    "/plugin-chat/delete" -> {
                        deletePosted.countDown()
                        exchange.answer(202)
                    }
                    else -> exchange.answer(404)
                }
            }

            model.draftText = "Hello"
            assertTrue(model.send())
            assertTrue(postStarted.await(5, TimeUnit.SECONDS))

            model.stop()
            assertTrue(rereadStarted.await(5, TimeUnit.SECONDS))

            // Delete starts while stop()'s state read is still in flight.
            model.delete()
            assertTrue(deletePosted.await(5, TimeUnit.SECONDS))
            assertTrue(model.isDeleting)

            // Release stop()'s stale read: must NOT overwrite the delete in progress or restore the draft.
            releaseReread.countDown()
            Thread.sleep(100)
            assertTrue(model.isDeleting)
            assertEquals("", model.draftText)
            assertNull(model.pendingSend)
        } finally {
            scope.cancel()
        }
    }
}
