package com.ericedouard.life.connector

import com.ericedouard.life.PairLink
import com.ericedouard.life.LifePairing
import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.FakeLife.Companion.cutOff
import com.ericedouard.life.settings.SettingsModel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Request
import kotlin.concurrent.thread
import java.util.concurrent.atomic.AtomicInteger
import java.net.ServerSocket
import java.net.InetAddress
import com.ericedouard.life.settings.ReportingChange
import com.ericedouard.life.settings.changeSetting
import com.ericedouard.life.thread.readLifeConversation
import com.ericedouard.life.settings.readReporting
import com.ericedouard.life.settings.readSettings
import com.ericedouard.life.settings.setReporting

/** The sign-in and calls, end to end against a made-up Life on the loopback. */
class ConnectorTest {
    private val life = FakeLife()

    @After fun stop() = life.close()

    private fun failure(block: suspend () -> Unit) = runBlocking { runCatching { block() }.exceptionOrNull() }

    @Test fun pairsWithTheCodeThenCalls() = runBlocking {
        val credentials = life.pair()
        assertEquals(LifeTokens("access-1", "refresh-1", credentials.tokens.expiresAt), credentials.tokens)
        assertEquals(LifeEndpoint(life.origin, "client-1", "${life.origin}/token", "${life.origin}/mcp"), credentials.endpoint)
        // Each pairing is its own.
        assertNotEquals(credentials.pairingId, life.pair().pairingId)
        val client = MCPClient(FakeLife.Memory(credentials))
        assertEquals("""{"ok":true}""", client.call(credentials.pairingId, "read_life_conversation"))
        val lines = mutableListOf<String>()
        assertEquals("""{"ok":true}""", client.call(credentials.pairingId, "ask_life", answerKey = "tap-1") { lines += it })
        assertEquals(listOf("""{"kind":"thinking"}"""), lines)
        assertEquals("tap-1", life.meta(1)["life/answerKey"]!!.jsonPrimitive.content)
    }

    @Test fun phoneProofStaysOnTheNativeAuthorizationRequest() {
        val proof = "p".repeat(43)
        val link = PairLink.parse("life://pair?life=${life.origin}&code=ABC234&phoneProof=$proof")!!
        LifeOAuth().pair(link.life!!)
        assertEquals(proof, life.approval["phoneProof"])
        assertEquals("ABC234", life.approval["pairing"])
    }

    // android-sync-setting: the actual API and wire arguments against the loopback server.
    @Test fun readsAndChangesSettings() = runBlocking {
        val credentials = life.pair()
        val api = LifeAPI(MCPClient(FakeLife.Memory(credentials)), credentials.pairingId)
        val row = """{"key":"phone.androidSyncOn","label":"Pendant sync","section":"pendant","value":true,"isChanged":true}"""
        life.answer = { """{"version":"v1","sections":[],"settings":[$row]}""" }
        val held = api.readSettings()
        assertEquals(JsonPrimitive(true), held.setting("phone.androidSyncOn")!!.value)
        life.answer = { """{"unchanged":true,"version":"v1"}""" }
        assertTrue(held === api.readSettings(held))
        life.answer = { """{"ok":true}""" }
        api.changeSetting("phone.androidSyncOn", JsonPrimitive(false), confirmed = false)
        api.changeSetting("a", JsonNull, confirmed = true)
        val params = life.bodies.map { Json.parseToJsonElement(it).jsonObject["params"]!!.jsonObject }
        assertEquals(listOf("read_settings", "read_settings", "change_setting", "change_setting"), params.map { it["name"]!!.jsonPrimitive.content })
        val arguments = listOf(
            "{}", """{"ifNot":"v1"}""", """{"changes":[{"key":"phone.androidSyncOn","value":false}]}""",
            """{"changes":[{"key":"a","value":null}],"confirmed":true}""",
        )
        assertEquals(arguments.map(Json::parseToJsonElement), params.map { it["arguments"] })
        life.answer = { "not json" }
        assertTrue(failure { api.readSettings() } is LifeError.Failed)
    }

    /** Setup's one switch over Life's two reports: on only when both are, and both change in one call. */
    @Test fun theReportsToTheDeveloperAreOneSwitch() = runBlocking {
        val credentials = life.pair()
        val api = LifeAPI(MCPClient(FakeLife.Memory(credentials)), credentials.pairingId)
        fun reports(analytics: Boolean, diagnostics: Boolean) {
            val rows = mapOf("reporting.analytics" to analytics, "reporting.diagnostics" to diagnostics).map { (key, value) ->
                """{"key":"$key","label":"Reports","section":"privacy","value":$value,"isChanged":false}"""
            }
            life.answer = { """{"version":"v1","sections":[],"settings":$rows}""" }
        }
        reports(analytics = true, diagnostics = false)
        assertEquals(false, api.readReporting())
        reports(analytics = true, diagnostics = true)
        assertEquals(true, api.readReporting())
        api.setReporting(false)
        val change = Json.parseToJsonElement(life.bodies.last()).jsonObject["params"]!!.jsonObject["arguments"]
        assertEquals(
            Json.parseToJsonElement(
                """{"changes":[{"key":"reporting.analytics","value":false},{"key":"reporting.diagnostics","value":false}],"confirmed":true}""",
            ),
            change,
        )
    }

    /** Its answer lost, Life is asked what it holds; that lost too, nobody knows. A refusal changed nothing. */
    @Test fun aLostChangeOfTheReportsIsReadAgain() = runBlocking {
        val credentials = life.pair()
        val api = LifeAPI(MCPClient(FakeLife.Memory(credentials)), credentials.pairingId)
        fun after(held: Boolean?, isRefused: Boolean = false) {
            life.mcp = { exchange, body ->
                val text = when {
                    "change_setting" in body -> if (isRefused) "Not now." else null
                    held == null -> null
                    else -> """{"version":"v1","sections":[],"settings":[""" + listOf("analytics", "diagnostics").joinToString {
                        """{"key":"reporting.$it","label":"Reports","section":"privacy","value":$held,"isChanged":false}"""
                    } + "]}"
                }
                if (text == null) exchange.cutOff(500, """{"jsonrpc":"2.0","id":1,"res""")
                else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":$isRefused,"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
            }
        }
        after(held = false)
        assertEquals(ReportingChange(false), api.setReporting(false))
        after(held = true)
        assertEquals(ReportingChange(true, SettingsModel.NOT_KEPT), api.setReporting(false))
        after(held = null)
        assertEquals(ReportingChange(null, SettingsModel.UNKNOWN), api.setReporting(false))
        after(held = false, isRefused = true)
        assertEquals(ReportingChange(true, "Not changed. Not now."), api.setReporting(false))
    }

    @Test fun aPollNamesItsEventAndNoTool() = runBlocking {
        val credentials = life.pair()
        val client = MCPClient(FakeLife.Memory(credentials))
        val heads = mutableListOf<List<String?>>()
        val news = """{"cursor":"k1","events":[]}"""
        life.mcp = { exchange, _ ->
            heads += listOf("mcp-method", "mcp-name").map(exchange.requestHeaders::getFirst)
            exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":$news}""")
        }
        assertEquals(news, client.poll(credentials.pairingId, "chat.changed", cursor = null, waitMillis = 0))
        client.poll(credentials.pairingId, "chat.changed", cursor = "k1", waitMillis = 50_000)
        assertEquals(List(2) { listOf("events/poll", null) }, heads)
        val sent = life.bodies.map { Json.parseToJsonElement(it).jsonObject }
        assertEquals(List(2) { JsonPrimitive("events/poll") }, sent.map { it["method"] })
        val (first, held) = sent.map { it["params"]!!.jsonObject - "_meta" }
        assertEquals(setOf("name", "arguments"), first.keys)
        assertEquals(JsonPrimitive("k1") to JsonPrimitive(50_000), held["cursor"] to held["wait"])
    }

    @Test fun aWrongCodeIsSaid() {
        assertThrows(LifeError.WrongCode::class.java) { LifeOAuth().pair(LifePairing(life.origin, "ZZZ999")) }
    }

    @Test fun refreshesOnceAfterA401() = runBlocking {
        val store = FakeLife.Memory(life.pair())
        life.accessToken = "access-2"
        assertEquals("""{"ok":true}""", MCPClient(store).call(store.held!!.pairingId, "read_life_conversation"))
        assertEquals(1, life.refreshes)
        assertEquals("refresh-2", store.held!!.tokens.refresh)
    }

    @Test fun aRefusedRefreshEndsThePairing() {
        val held = life.pair()
        val store = FakeLife.Memory(held.copy(tokens = held.tokens.copy(refresh = "spent", expiresAt = 0)))
        assertEquals(LifeError.NotPaired, failure { MCPClient(store).call(held.pairingId, "read_life_conversation") })
        assertEquals(null, store.held)
    }

    /** The computer sleeps behind a proxy that answers for it: not reached, nothing sent, the pairing kept. */
    @Test fun aRefreshAnswered502KeepsThePairingAndSendsNothing() {
        val held = life.pair().let { it.copy(tokens = it.tokens.copy(expiresAt = 0)) }
        val store = FakeLife.Memory(held)
        var asked = 0
        life.token = { exchange, _ -> asked++; exchange.answer(502) }
        val error = failure { MCPClient(store).call(held.pairingId, "answer_request_for_owner", answerKey = "tap-1") }
        assertEquals(LifeError.Unreachable, error)
        assertEquals("Your computer cannot be reached.", (error as LifeError).reason)
        assertEquals(2, asked)
        assertEquals(held, store.held)
        assertTrue(life.bodies.isEmpty())
    }

    /** Life itself answers, and fails: the computer is not out of reach, and still nothing was sent. */
    @Test fun aRefreshAnswered500IsNoUnreachableComputer() {
        val held = life.pair().let { it.copy(tokens = it.tokens.copy(expiresAt = 0)) }
        val store = FakeLife.Memory(held)
        life.token = { exchange, _ -> exchange.answer(500) }
        val error = failure { MCPClient(store).call(held.pairingId, "answer_request_for_owner", answerKey = "tap-1") }
        assertFalse((error as LifeError.Failed).hasGone)
        val tap = CallError.of(error)
        assertEquals("Life could not sign this phone in just now.", tap.reason)
        assertTrue("the tap may go again", tap.isTransient && ActionFailure.of(tap).let { it.hasNeverLeft && it.isSameTap && it.canTryAgain })
        assertEquals(held, store.held)
        assertTrue(life.bodies.isEmpty())
    }

    // Pairing again while a call of the last pairing is under way.

    @Test fun aRefusalOfTheLastPairingNeverClearsTheNewOne() {
        val old = life.pair()
        val new = life.pair()
        val store = FakeLife.Memory(old.copy(tokens = old.tokens.copy(refresh = "spent", expiresAt = 0)))
        // He pairs again while the old pairing's refresh is on its way, and Life refuses that refresh.
        life.token = { exchange, _ ->
            store.save(new)
            exchange.answer(400, """{"error":"invalid_grant"}""")
        }
        assertEquals(LifeError.NotPaired, failure { MCPClient(store).call(old.pairingId, "read_life_conversation") })
        assertEquals(new, store.held)
    }

    @Test fun aRefreshOfTheLastPairingNeverOverwritesTheNewOne() {
        val old = life.pair()
        val new = life.pair()
        val store = FakeLife.Memory(old.copy(tokens = old.tokens.copy(expiresAt = 0)))
        life.token = { exchange, _ ->
            store.save(new)
            exchange.answer(200, """{"access_token":"access-9","refresh_token":"refresh-9","expires_in":3600}""")
        }
        assertEquals(LifeError.NotPaired, failure { MCPClient(store).call(old.pairingId, "read_life_conversation") })
        assertEquals(new, store.held)
        assertTrue(life.bodies.isEmpty())
    }

    @Test fun aCallOfAnotherPairingIsNeverSent() {
        val store = FakeLife.Memory(life.pair())
        assertEquals(LifeError.NotPaired, failure { MCPClient(store).call("an-earlier-pairing", "read_life_conversation") })
        assertTrue(life.bodies.isEmpty())
    }

    // A normal failure is a LifeError, never a crash.

    @Test fun aBodyCutOffIsDropped() {
        val credentials = life.pair()
        life.mcp = { exchange, _ -> exchange.cutOff(500, """{"jsonrpc":"2.0","id":1,"res""") }
        assertEquals(LifeError.StreamDropped, failure { MCPClient(FakeLife.Memory(credentials)).call(credentials.pairingId, "read_life_conversation") })
    }

    @Test fun aStreamCutOffBeforeItsResultIsDropped() {
        val credentials = life.pair()
        life.mcp = { exchange, _ -> exchange.cutOff(5000, ": hi\n\ndata: {\"jsonrpc\"", "text/event-stream") }
        val error = failure { MCPClient(FakeLife.Memory(credentials)).call(credentials.pairingId, "ask_life") {} }
        assertEquals(LifeError.StreamDropped, error)
    }

    @Test fun anAnswerNotJsonOrOfTheWrongShapeFails() {
        val credentials = life.pair()
        val client = MCPClient(FakeLife.Memory(credentials))
        for (body in listOf("<html>", """{"jsonrpc":"2.0","id":1,"result":{"content":{"text":1}}}""", """{"id":"x","result":[]}""")) {
            life.mcp = { exchange, _ -> exchange.answer(200, body) }
            assertTrue(body, failure { client.call(credentials.pairingId, "read_life_conversation") } is LifeError.Failed)
        }
        // A tool's text that isn't the thread: a LifeError from the API too.
        life.mcp = null
        life.answer = { "not json" }
        assertTrue(failure { LifeAPI(client, credentials.pairingId).readLifeConversation() } is LifeError.Failed)
    }

    @Test fun aSignInCutOffOrUnreadableFails() {
        life.discovery = """{"resource":"""
        assertTrue(runCatching { life.pair() }.exceptionOrNull() is LifeError.Failed)
        life.discovery = null
        life.token = { exchange, _ -> exchange.cutOff(500, """{"access_token":""") }
        assertTrue(runCatching { life.pair() }.exceptionOrNull() is LifeError.Unreachable)
    }

    /** A kept connection that ends after a POST went out: OkHttp would send it again on a new one, unasked. */
    @Test fun aPostWhoseBytesWentOutIsNeverSentAgain() {
        val posts = AtomicInteger()
        ServerSocket(0, 5, InetAddress.getLoopbackAddress()).use { server ->
            thread(isDaemon = true) {
                while (true) {
                    val socket = runCatching { server.accept() }.getOrNull() ?: break
                    val reader = socket.getInputStream().bufferedReader()
                    while (true) {
                        // To the end of the head; the body is empty.
                        while (!reader.readLine().isNullOrEmpty()) Unit
                        if (posts.incrementAndGet() > 1) break
                        socket.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n".toByteArray())
                    }
                    socket.close()
                }
            }
            val request = Request.Builder().url("http://127.0.0.1:${server.localPort}/").post(ByteArray(0).toRequestBody()).build()
            LifeOAuth.defaultHttp.newCall(request).execute().close()
            assertTrue(runCatching { LifeOAuth.defaultHttp.newCall(request).execute().close() }.isFailure)
            assertEquals(2, posts.get())
        }
    }

    @Test fun aServerGoneIsUnreachable() {
        val credentials = life.pair()
        life.close()
        assertTrue(failure { MCPClient(FakeLife.Memory(credentials)).call(credentials.pairingId, "read_life_conversation") } is LifeError.Unreachable)
    }

    /** S256 (RFC 7636): base64url of the verifier's SHA-256, unpadded (the value from Python's `hashlib`). */
    @Test fun challengeIsS256() {
        assertEquals("JFn57Tlvl4gZ1tmZorjSSVFiLoaFJfeFQa2pXMXHmeg", LifeOAuth.challenge("dBjftJeZ4CVP-mJ92ZovEApHZpBKxmmQ9QtMGrZ0XWJ"))
    }

    @Test fun readsServerSentEvents() {
        val parser = SSEParser()
        val events = listOf(": comment", "data: a", "data:b", "event: x", "\r", "data: cut").mapNotNull(parser::feed)
        assertEquals(listOf("a\nb"), events)
    }
}
