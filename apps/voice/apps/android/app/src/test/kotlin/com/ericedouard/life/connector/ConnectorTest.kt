package com.ericedouard.life.connector

import com.ericedouard.life.LifePairing
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.net.InetSocketAddress
import java.net.URLDecoder

/** The sign-in and a call, end to end against a made-up Life on the loopback, as Life's `oauth.ts` and `/mcp` answer. */
class ConnectorTest {
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val origin = "http://127.0.0.1:${server.address.port}"
    private var accessToken = "access-1"
    private var refreshes = 0
    private val bodies = mutableListOf<String>()
    private var challenge: String? = null

    private class Memory(var held: LifeCredentials? = null) : TokenStore {
        override fun load() = held
        override fun save(credentials: LifeCredentials?) { held = credentials }
    }

    init {
        fun HttpExchange.answer(code: Int, body: String = "", type: String = "application/json") {
            responseHeaders.add("content-type", type)
            sendResponseHeaders(code, if (body.isEmpty()) -1 else body.toByteArray().size.toLong())
            if (body.isNotEmpty()) responseBody.use { it.write(body.toByteArray()) }
            close()
        }
        fun HttpExchange.form() = requestBody.readBytes().decodeToString().split("&").associate {
            val (k, v) = it.split("=", limit = 2)
            k to URLDecoder.decode(v, "UTF-8")
        }
        server.createContext("/.well-known/oauth-protected-resource/mcp") {
            it.answer(200, """{"resource":"$origin/mcp","authorization_servers":["$origin"]}""")
        }
        server.createContext("/.well-known/oauth-authorization-server") {
            it.answer(200, """{"authorization_endpoint":"$origin/authorize","token_endpoint":"$origin/token","registration_endpoint":"$origin/register"}""")
        }
        server.createContext("/register") { it.answer(201, """{"client_id":"client-1"}""") }
        server.createContext("/authorize") {
            val form = it.form()
            challenge = form["code_challenge"]
            if (form["pairing"] != "ABC234") return@createContext it.answer(200, "<form>", "text/html")
            it.responseHeaders.add("location", "http://127.0.0.1/life-app?code=approval-1&state=${form["state"]}")
            it.answer(302)
        }
        server.createContext("/token") {
            val form = it.form()
            when (form["grant_type"]) {
                "authorization_code" -> {
                    assertEquals(LifeOAuth.challenge(form["code_verifier"]!!), challenge)
                    it.answer(200, """{"access_token":"access-1","refresh_token":"refresh-1","expires_in":3600}""")
                }
                else -> {
                    refreshes++
                    if (form["refresh_token"] != "refresh-1") return@createContext it.answer(400, """{"error":"invalid_grant"}""")
                    accessToken = "access-2"
                    it.answer(200, """{"access_token":"access-2","refresh_token":"refresh-2","expires_in":3600}""")
                }
            }
        }
        server.createContext("/mcp") {
            if (it.requestHeaders.getFirst("authorization") != "Bearer $accessToken") return@createContext it.answer(401)
            val body = it.requestBody.readBytes().decodeToString().also(bodies::add)
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val token = params["_meta"]!!.jsonObject["progressToken"]?.jsonPrimitive?.content
            val result = """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\"ok\":true}"}]}}"""
            if (token == null) return@createContext it.answer(200, result)
            val progress = """{"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"$token","message":"{\"kind\":\"thinking\"}"}}"""
            it.answer(200, ": hi\n\ndata: $progress\n\ndata: $result\n\n", "text/event-stream")
        }
        server.start()
    }

    @After fun stop() = server.stop(0)

    @Test fun pairsWithTheCodeThenCalls() = runBlocking {
        val credentials = LifeOAuth().pair(LifePairing(origin, "ABC234"))
        assertEquals(LifeTokens("access-1", "refresh-1", credentials.tokens.expiresAt), credentials.tokens)
        assertEquals(LifeEndpoint(origin, "client-1", "$origin/token", "$origin/mcp"), credentials.endpoint)
        val client = MCPClient(Memory(credentials))
        assertEquals("""{"ok":true}""", client.call("read_thread"))
        val lines = mutableListOf<String>()
        assertEquals("""{"ok":true}""", client.call("ask_main_session", answerKey = "tap-1") { lines += it })
        assertEquals(listOf("""{"kind":"thinking"}"""), lines)
        val meta = Json.parseToJsonElement(bodies.last()).jsonObject["params"]!!.jsonObject["_meta"]!!.jsonObject
        assertEquals("tap-1", meta["life/answerKey"]!!.jsonPrimitive.content)
    }

    @Test fun aWrongCodeIsSaid() {
        assertThrows(LifeError.WrongCode::class.java) { LifeOAuth().pair(LifePairing(origin, "ZZZ999")) }
    }

    @Test fun refreshesOnceAfterA401() = runBlocking {
        val store = Memory(LifeOAuth().pair(LifePairing(origin, "ABC234")))
        accessToken = "access-2"
        assertEquals("""{"ok":true}""", MCPClient(store).call("read_thread"))
        assertEquals(1, refreshes)
        assertEquals("refresh-2", store.held!!.tokens.refresh)
    }

    @Test fun aRefusedRefreshEndsThePairing() = runBlocking {
        val held = LifeOAuth().pair(LifePairing(origin, "ABC234"))
        val store = Memory(held.copy(tokens = held.tokens.copy(refresh = "spent", expiresAt = 0)))
        val error = runCatching { MCPClient(store).call("read_thread") }.exceptionOrNull()
        assertEquals(LifeError.NotPaired, error)
        assertNull(store.held)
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
