package com.ericedouard.life.connector

import com.ericedouard.life.messaging.readCodeSaves
import com.ericedouard.life.messaging.changeCodeSaves
import com.ericedouard.life.messaging.CodeSaves
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.MediaType.Companion.toMediaType
import com.ericedouard.life.maclink.PairLink
import com.ericedouard.life.maclink.LifePairing
import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.CallError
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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.maclink.MacLinkDropped
import com.ericedouard.life.maclink.MacLinkNotPaired
import com.ericedouard.life.maclink.MacLinkUnreachable
import okhttp3.Interceptor
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Request
import java.io.EOFException
import java.io.IOException
import java.net.ProtocolException
import java.net.SocketTimeoutException
import javax.net.ssl.SSLException
import kotlin.concurrent.thread
import java.util.concurrent.atomic.AtomicInteger
import java.net.ServerSocket
import java.net.InetAddress
import com.ericedouard.life.settings.changeSetting
import com.ericedouard.life.thread.readLifeConversation
import com.ericedouard.life.settings.canInviteReporting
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

    /** Only a host advertising unanswered reports can invite. A refusal sends both values. */
    @Test fun reportChoicesAreIndependent() = runBlocking {
        val credentials = life.pair()
        val api = LifeAPI(MCPClient(FakeLife.Memory(credentials)), credentials.pairingId)
        fun reports(analytics: Boolean, diagnostics: Boolean, flag: String = "") {
            val rows = mapOf("reporting.analytics" to analytics, "reporting.diagnostics" to diagnostics).map { (key, value) ->
                """{"key":"$key","label":"Reports","section":"privacy","value":$value,"isChanged":false}"""
            }
            life.answer = { """{${flag}"version":"v1","sections":[],"settings":$rows}""" }
        }
        val fresh = """"reportingUnanswered":true,"""
        reports(false, false)
        assertEquals(false, api.canInviteReporting())
        reports(true, false, fresh)
        assertEquals(false, api.canInviteReporting())
        reports(false, false, fresh)
        assertEquals(true, api.canInviteReporting())
        api.setReporting(usage = false, errors = false)
        val change = Json.parseToJsonElement(life.bodies.last()).jsonObject["params"]!!.jsonObject["arguments"]
        assertEquals(
            Json.parseToJsonElement(
                """{"changes":[{"key":"reporting.analytics","value":false},{"key":"reporting.diagnostics","value":false}],"confirmed":true,"initialReporting":true}""",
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
                    else -> """{"reportingUnanswered":false,"version":"v1","sections":[],"settings":[""" + listOf("analytics", "diagnostics").joinToString {
                        """{"key":"reporting.$it","label":"Reports","section":"privacy","value":$held,"isChanged":false}"""
                    } + "]}"
                }
                if (text == null) exchange.cutOff(500, """{"jsonrpc":"2.0","id":1,"res""")
                else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":$isRefused,"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
            }
        }
        after(held = false)
        assertEquals(true, api.setReporting(false, false))
        after(held = true)
        assertEquals(true, api.setReporting(false, false))
        after(held = null)
        assertEquals(false, api.setReporting(false, false))
        after(held = false, isRefused = true)
        assertEquals(false, api.setReporting(false, false))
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

    @Test fun codeSavesRefreshAndAcceptAnEmptyHost() = runBlocking {
        val credentials = life.pair()
        life.accessToken = "access-2"
        val http = LifeOAuth.defaultHttp.newBuilder().addInterceptor { chain ->
            val request = chain.request()
            if (request.url.encodedPath != "/code-saves") return@addInterceptor chain.proceed(request)
            val status = when {
                request.header("authorization") != "Bearer access-2" -> 401
                request.method == "GET" -> 200
                else -> 413
            }
            val text = if (status == 413) "Encrypted saves are full" else "null"
            okhttp3.Response.Builder().request(request).protocol(okhttp3.Protocol.HTTP_1_1)
                .code(status).message("Synthetic").body(text.toResponseBody("text/plain".toMediaType()))
                .header("content-type", "text/plain").build()
        }.build()
        val api = LifeAPI(MCPClient(FakeLife.Memory(credentials), http = { http }), credentials.pairingId)
        assertEquals(null, api.readCodeSaves())
        assertEquals(1, life.refreshes)
        val full = runCatching { api.changeCodeSaves(CodeSaves.Change("synthetic", remove = "test")) }.exceptionOrNull()
        assertEquals(413, (full as LifeError.Failed).status)
    }

    @Test fun refreshesOnceAfterA401() = runBlocking {
        val store = FakeLife.Memory(life.pair())
        life.accessToken = "access-2"
        assertEquals("""{"ok":true}""", MCPClient(store).call(store.held!!.pairingId, "read_life_conversation"))
        assertEquals(1, life.refreshes)
        assertEquals("refresh-2", store.held!!.tokens.refresh)
    }

    @Test fun aRefusedRefreshKeepsThePairingAndRecovers() = runBlocking {
        val held = life.pair()
        val expired = held.copy(tokens = held.tokens.copy(expiresAt = 0))
        val store = FakeLife.Memory(expired)
        var refuse = true
        life.token = { exchange, _ ->
            if (refuse) exchange.answer(400, """{"error":"invalid_grant"}""")
            else exchange.answer(200, """{"access_token":"access-2","refresh_token":"refresh-2","expires_in":3600}""")
        }
        assertEquals(LifeError.UnknownPhone, failure { MCPClient(store).call(held.pairingId, "read_life_conversation") })
        assertEquals(expired, store.held)
        // Once the real host answers again, the same pairing succeeds and saves one new token.
        refuse = false
        life.accessToken = "access-2"
        assertEquals("""{"ok":true}""", MCPClient(store).call(held.pairingId, "read_life_conversation"))
        assertEquals(held.pairingId, store.held?.pairingId)
        assertEquals("refresh-2", store.held?.tokens?.refresh)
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

    @Test fun isRetryableDropAcceptsOnlyPreHeaderDrops() {
        assertTrue(MCPClient.isRetryableDrop(MacLinkDropped()))
        assertTrue(MCPClient.isRetryableDrop(EOFException()))
        assertTrue(MCPClient.isRetryableDrop(IOException("unexpected end of stream", EOFException())))
        assertFalse(MCPClient.isRetryableDrop(SSLException("closed", EOFException())))
        assertFalse(MCPClient.isRetryableDrop(SocketTimeoutException("timeout")))
        assertFalse(MCPClient.isRetryableDrop(ProtocolException("truncated")))
        assertFalse(MCPClient.isRetryableDrop(MacLinkNotPaired()))
        assertFalse(MCPClient.isRetryableDrop(MacLinkUnreachable()))
    }

    /** Real OkHttp keep-alive drop before headers (wrapped EOFException): allowlisted reads recover once; mutations,
     * inference tools, and unknown tools never retry. */
    @Test fun staleKeepAliveDropRetriesOnlyAllowlistedReads() = runBlocking {
        val okBody = """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\"ok\":true}"}]}}"""
        suspend fun runScenario(tool: String): Pair<Result<String>, Int> {
            val attemptsOnSecondCall = AtomicInteger()
            ServerSocket(0, 5, InetAddress.getLoopbackAddress()).use { server ->
                val connections = AtomicInteger()
                thread(isDaemon = true) {
                    while (true) {
                        val socket = runCatching { server.accept() }.getOrNull() ?: break
                        val conn = connections.incrementAndGet()
                        thread(isDaemon = true) {
                            socket.use {
                                val input = it.getInputStream()
                                fun readRequest(): Boolean {
                                    val headerBuf = StringBuilder()
                                    var contentLength = 0
                                    while (true) {
                                        val b = input.read()
                                        if (b == -1) return false
                                        headerBuf.append(b.toChar())
                                        if (headerBuf.endsWith("\r\n\r\n")) break
                                    }
                                    for (line in headerBuf.toString().split("\r\n")) {
                                        if (line.lowercase().startsWith("content-length:")) {
                                            contentLength = line.substringAfter(':').trim().toInt()
                                        }
                                    }
                                    var remaining = contentLength
                                    val buf = ByteArray(1024)
                                    while (remaining > 0) {
                                        val n = input.read(buf, 0, minOf(remaining, buf.size))
                                        if (n == -1) return false
                                        remaining -= n
                                    }
                                    return true
                                }
                                if (conn == 1) {
                                    // First call succeeds and keeps socket open in OkHttp's pool.
                                    if (!readRequest()) return@use
                                    val resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${okBody.length}\r\n\r\n$okBody"
                                    it.getOutputStream().write(resp.toByteArray())
                                    it.getOutputStream().flush()
                                    // Second call reuses the pooled socket, which closes before response headers!
                                    if (!readRequest()) return@use
                                    attemptsOnSecondCall.incrementAndGet()
                                } else {
                                    // Fresh socket after retry.
                                    if (!readRequest()) return@use
                                    attemptsOnSecondCall.incrementAndGet()
                                    val resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${okBody.length}\r\n\r\n$okBody"
                                    it.getOutputStream().write(resp.toByteArray())
                                    it.getOutputStream().flush()
                                }
                            }
                        }
                    }
                }
                val origin = "http://127.0.0.1:${server.localPort}"
                val creds = LifeCredentials(
                    pairingId = "pair-1",
                    endpoint = LifeEndpoint(origin, "client-1", "$origin/token", "$origin/mcp"),
                    tokens = LifeTokens("access-1", "refresh-1", System.currentTimeMillis() + 3_600_000L),
                )
                val poolClient = LifeOAuth.defaultHttp.newBuilder().build()
                val mcp = MCPClient(FakeLife.Memory(creds), http = { poolClient })
                // Warm the keep-alive pool.
                assertEquals("""{"ok":true}""", mcp.call(creds.pairingId, "read_life_conversation"))
                val outcome = runCatching { mcp.call(creds.pairingId, tool) }
                return outcome to attemptsOnSecondCall.get()
            }
        }

        val (readOutcome, readAttempts) = runScenario("read_life_conversation")
        assertEquals("""{"ok":true}""", readOutcome.getOrThrow())
        assertEquals(2, readAttempts)

        for (blocked in listOf("ask_life", "change_setting", "read_hey_life_request_end", "read_custom_action", "search_custom_action")) {
            val (outcome, attempts) = runScenario(blocked)
            assertEquals(blocked, LifeError.Unreachable, outcome.exceptionOrNull())
            assertEquals(blocked, 1, attempts)
        }
    }

    /** Single shared drop-retry budget across 401 refresh: drop -> 401 -> refresh -> drop stops at 3 resource requests. */
    @Test fun dropRetryBudgetIsSharedAcross401Refresh() = runBlocking {
        fun clientWithDrops(dropOnAttempts: Set<Int>, counter: AtomicInteger): Pair<LifeCredentials, MCPClient> {
            val credentials = life.pair()
            val dropping = LifeOAuth.defaultHttp.newBuilder()
                .addInterceptor(Interceptor { chain ->
                    val path = chain.request().url.encodedPath
                    if (!path.endsWith("/token")) {
                        val n = counter.incrementAndGet()
                        if (n in dropOnAttempts) throw MacLinkDropped()
                    }
                    chain.proceed(chain.request())
                })
                .build()
            return credentials to MCPClient(FakeLife.Memory(credentials), http = { dropping })
        }

        // drop -> 401 -> refresh -> drop = exactly 3 resource requests, fails Unreachable.
        run {
            life.accessToken = "access-2"
            life.refreshes = 0
            val attempts = AtomicInteger()
            val (creds, mcp) = clientWithDrops(setOf(1, 3), attempts)
            assertEquals(LifeError.Unreachable, failure { mcp.call(creds.pairingId, "read_life_conversation") })
            assertEquals(3, attempts.get())
            assertEquals(1, life.refreshes)
        }

        // drop -> 401 -> refresh -> ok = 3 resource requests, succeeds.
        run {
            life.accessToken = "access-2"
            life.refreshes = 0
            val attempts = AtomicInteger()
            val (creds, mcp) = clientWithDrops(setOf(1), attempts)
            assertEquals("""{"ok":true}""", mcp.call(creds.pairingId, "read_life_conversation"))
            assertEquals(3, attempts.get())
            assertEquals(1, life.refreshes)
        }

        // GET file exchange: drop -> 401 -> refresh -> drop = 3 resource requests, fails Unreachable.
        run {
            life.accessToken = "access-2"
            life.refreshes = 0
            val attempts = AtomicInteger()
            val (creds, mcp) = clientWithDrops(setOf(1, 3), attempts)
            assertEquals(
                LifeError.Unreachable,
                failure { mcp.exchange(creds.pairingId, "/files/f1", { get() }) { it.body.string() } },
            )
            assertEquals(3, attempts.get())
            assertEquals(1, life.refreshes)
        }

        // POST file exchange: never retries on drop (1 request).
        run {
            life.accessToken = "access-1"
            val attempts = AtomicInteger()
            val (creds, mcp) = clientWithDrops(setOf(1), attempts)
            assertEquals(
                LifeError.Unreachable,
                failure { mcp.exchange(creds.pairingId, "/files", { post("abc".toRequestBody()) }) { it.body.string() } },
            )
            assertEquals(1, attempts.get())
        }

        // watch: drop -> 401 -> refresh -> drop = 3 resource requests, fails Unreachable; mid-body IOException does not retry.
        run {
            life.accessToken = "access-2"
            life.refreshes = 0
            val attempts = AtomicInteger()
            val (creds, mcp) = clientWithDrops(setOf(1, 3), attempts)
            assertEquals(
                LifeError.Unreachable,
                failure { mcp.watch(creds.pairingId, "/files/f1", idleSeconds = 10, refusal = "link") { it.body.string() } },
            )
            assertEquals(3, attempts.get())
            assertEquals(1, life.refreshes)
        }
        run {
            life.accessToken = "access-1"
            val attempts = AtomicInteger()
            val (creds, mcp) = clientWithDrops(emptySet(), attempts)
            assertEquals(
                LifeError.Unreachable,
                failure { mcp.watch(creds.pairingId, "/files/f1", idleSeconds = 10, refusal = "link") { throw MacLinkDropped() } },
            )
            assertEquals(1, attempts.get())
        }

        // watch with retryOnDrop = false: never re-issues GET on a dropped connection (1 request), but still refreshes on 401.
        run {
            life.accessToken = "access-1"
            val attempts = AtomicInteger()
            val (creds, mcp) = clientWithDrops(setOf(1), attempts)
            assertEquals(
                LifeError.Unreachable,
                failure { mcp.watch(creds.pairingId, "/files/f1", idleSeconds = 10, refusal = "link", retryOnDrop = false) { it.body.string() } },
            )
            assertEquals(1, attempts.get())
        }
        run {
            life.accessToken = "access-2"
            life.refreshes = 0
            val attempts = AtomicInteger()
            val (creds, mcp) = clientWithDrops(emptySet(), attempts)
            val reply = mcp.watch(creds.pairingId, "/files/f1", idleSeconds = 10, refusal = "link", retryOnDrop = false) { it.body.string() }
            assertEquals("the bytes", reply)
            assertEquals(2, attempts.get())
            assertEquals(1, life.refreshes)
        }
    }
}
