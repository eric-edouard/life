package com.ericedouard.life.connector

import com.ericedouard.life.PairLink
import com.ericedouard.life.LifePairing
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.FakeLife.Companion.cutOff
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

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
        assertTrue(failure { LifeAPI(client, credentials.pairingId).answerRequestForOwner("dec_1", "v1", "send", "tap-1") } is LifeError.Failed)
    }

    @Test fun aSignInCutOffOrUnreadableFails() {
        life.discovery = """{"resource":"""
        assertTrue(runCatching { life.pair() }.exceptionOrNull() is LifeError.Failed)
        life.discovery = null
        life.token = { exchange, _ -> exchange.cutOff(500, """{"access_token":""") }
        assertTrue(runCatching { life.pair() }.exceptionOrNull() is LifeError.Unreachable)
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
