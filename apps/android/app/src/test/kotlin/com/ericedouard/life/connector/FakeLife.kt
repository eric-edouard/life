package com.ericedouard.life.connector

import com.ericedouard.life.maclink.LifePairing
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.net.InetSocketAddress
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import com.ericedouard.life.update.hostUpdate
import com.ericedouard.life.signin.signIn

/** A made-up Life on the loopback, answering as `oauth.ts` and `/mcp` do. Tests swap `mcp` and `token` to misbehave. */
class FakeLife : AutoCloseable {
    private val threads = Executors.newCachedThreadPool()
    private val ending = CountDownLatch(1)
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    val origin = "http://127.0.0.1:${server.address.port}"
    var accessToken = "access-1"
    var refreshes = 0
    var challenge: String? = null
    @Volatile var approval: Map<String, String> = emptyMap()

    /** Each `/mcp` body received, in order. */
    val bodies: MutableList<String> = Collections.synchronizedList(mutableListOf())

    /** What a tool answers (its text), or a poll of an event (its result); `mcp` replaces the whole exchange. */
    var answer: (tool: String) -> String = { """{"ok":true}""" }
    var mcp: ((HttpExchange, String) -> Unit)? = null
    var token: ((HttpExchange, Map<String, String>) -> Unit)? = null
    var discovery: String? = null
    var newestVersion: String? = null
    /** What `/host-update` answers to a read (null) or to his answer: its code and text. */
    var hostUpdate: (answer: String?) -> Pair<Int, String> = { 204 to "" }
    /** What a step of a site's sign-in, or 1Password's page, gets: its code and text. */
    var signIn: (path: String, body: String) -> Pair<Int, String> = { _, _ -> 404 to "" }

    /** Each file received, in order; `files` replaces the whole exchange with `/files`. */
    val uploads: MutableList<String> = Collections.synchronizedList(mutableListOf())
    @Volatile var files: ((HttpExchange) -> Unit)? = null
    @Volatile var artifacts: ((HttpExchange) -> Unit)? = null
    @Volatile var computerScreen: ((HttpExchange) -> Unit)? = null
    @Volatile var pluginChat: ((HttpExchange) -> Unit)? = null

    class Memory(var held: LifeCredentials? = null) : TokenStore {
        override fun load() = held
        override fun save(credentials: LifeCredentials) { held = credentials }
        override fun swap(pairingId: String, credentials: LifeCredentials): Boolean {
            if (held?.pairingId != pairingId) return false
            held = credentials
            return true
        }
    }

    fun voice(handler: (HttpExchange) -> Unit) {
        server.createContext("/voice/") { handler(it) }
    }

    fun route(path: String, handler: (HttpExchange) -> Unit) {
        server.createContext(path) { handler(it) }
    }

    fun pair(): LifeCredentials = LifeOAuth().pair(LifePairing(origin, "ABC234"))

    init {
        server.createContext("/.well-known/oauth-protected-resource/mcp") {
            it.answer(200, discovery ?: """{"resource":"$origin/mcp","authorization_servers":["$origin"]}""")
        }
        server.createContext("/.well-known/oauth-authorization-server") {
            it.answer(200, """{"authorization_endpoint":"$origin/authorize","token_endpoint":"$origin/token","registration_endpoint":"$origin/register"}""")
        }
        server.createContext("/register") { it.answer(201, """{"client_id":"client-1"}""") }
        server.createContext("/authorize") {
            val form = it.form()
            approval = form
            challenge = form["code_challenge"]
            if (form["pairing"] != "ABC234") return@createContext it.answer(200, "<form>", "text/html")
            it.responseHeaders.add("location", "http://127.0.0.1/life-app?code=approval-1&state=${form["state"]}")
            it.answer(302)
        }
        server.createContext("/token") {
            val form = it.form()
            token?.let { custom -> return@createContext custom(it, form) }
            when (form["grant_type"]) {
                "authorization_code" -> {
                    check(LifeOAuth.challenge(form["code_verifier"]!!) == challenge)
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
        server.createContext("/host-update") {
            if (it.requestHeaders.getFirst("authorization") != "Bearer $accessToken") return@createContext it.answer(401)
            if (it.requestURI.query == "phone=android") newestVersion?.let { version -> it.responseHeaders.add("Life-Android-Version", version) }
            it.responseHeaders.add("Life-Protocol", "1-1")
            val (code, text) = hostUpdate(it.requestBody.readBytes().decodeToString().ifEmpty { null })
            it.answer(code, text)
        }
        server.createContext("/files") {
            if (it.requestHeaders.getFirst("authorization") != "Bearer $accessToken") return@createContext it.answer(401)
            files?.let { custom -> return@createContext custom(it) }
            if (it.requestMethod == "GET") return@createContext it.answer(200, "the bytes", "image/jpeg")
            val body = it.requestBody.readBytes().decodeToString().also(uploads::add)
            it.answer(200, """{"id":"${idOf(body)}","size":${body.length}}""")
        }
        server.createContext("/chat-files") {
            if (it.requestHeaders.getFirst("authorization") != "Bearer $accessToken") return@createContext it.answer(401)
            files?.let { custom -> return@createContext custom(it) }
            it.answer(200, "the bytes", "image/jpeg")
        }
        server.createContext("/artifacts") {
            if (it.requestHeaders.getFirst("authorization") != "Bearer $accessToken") return@createContext it.answer(401)
            artifacts?.let { custom -> return@createContext custom(it) }
            it.answer(404)
        }
        server.createContext("/computer-screen") {
            if (it.requestHeaders.getFirst("authorization") != "Bearer $accessToken") return@createContext it.answer(401)
            computerScreen?.let { custom -> return@createContext custom(it) }
            it.answer(404)
        }
        server.createContext("/plugin-chat") {
            if (it.requestHeaders.getFirst("authorization") != "Bearer $accessToken") return@createContext it.answer(401)
            pluginChat?.let { custom -> return@createContext custom(it) }
            it.answer(204)
        }
        for (path in listOf("/browser-turn", "/sign-in", "/vault", "/admin", "/unlock")) server.createContext(path) {
            if (it.requestHeaders.getFirst("authorization") != "Bearer $accessToken") return@createContext it.answer(401)
            val (code, text) = signIn(it.requestURI.path, it.requestBody.readBytes().decodeToString())
            it.answer(code, text)
        }
        server.createContext("/mcp") {
            if (it.requestHeaders.getFirst("authorization") != "Bearer $accessToken") return@createContext it.answer(401)
            val body = it.requestBody.readBytes().decodeToString().also(bodies::add)
            mcp?.let { custom -> return@createContext custom(it, body) }
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            if (it.requestHeaders.getFirst("mcp-method") == "events/poll") {
                return@createContext it.answer(200, """{"jsonrpc":"2.0","id":1,"result":${answer(params["name"]!!.jsonPrimitive.content)}}""")
            }
            val text = Json.encodeToString(answer(params["name"]!!.jsonPrimitive.content))
            val result = """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":$text}]}}"""
            val token = params["_meta"]!!.jsonObject["progressToken"]?.jsonPrimitive?.content
                ?: return@createContext it.answer(200, result)
            val progress = """{"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"$token","message":"{\"kind\":\"thinking\"}"}}"""
            it.answer(200, ": hi\n\ndata: $progress\n\ndata: $result\n\n", "text/event-stream")
        }
        // One thread per call: a call left hanging never hides the next one.
        server.executor = threads
        server.start()
    }

    /** The `_meta` of the `index`th `/mcp` call. */
    fun meta(index: Int) = Json.parseToJsonElement(bodies[index]).jsonObject["params"]!!.jsonObject["_meta"]!!.jsonObject

    /** Holds the exchange with no byte until the test ends, `first` sent before (none: not even its headers). */
    fun HttpExchange.hang(first: String? = null) {
        if (first != null) {
            responseHeaders.add("content-type", "text/event-stream")
            sendResponseHeaders(200, 0)
            responseBody.write(first.toByteArray())
            responseBody.flush()
        }
        ending.await()
        close()
    }

    override fun close() {
        ending.countDown()
        server.stop(0)
        threads.shutdown()
    }

    companion object {
        /** Life's id for a file: its bytes' own. */
        fun idOf(body: String) = "file_" + MessageDigest.getInstance("SHA-256").digest(body.toByteArray()).joinToString("") { "%02x".format(it) }

        fun HttpExchange.answer(code: Int, body: String = "", type: String = "application/json") {
            responseHeaders.add("content-type", type)
            sendResponseHeaders(code, if (body.isEmpty()) -1 else body.toByteArray().size.toLong())
            if (body.isNotEmpty()) responseBody.use { it.write(body.toByteArray()) }
            close()
        }

        /** Headers promising `promised` bytes, then fewer, then the connection closed: a body cut off. */
        fun HttpExchange.cutOff(promised: Long, sent: String, type: String = "application/json") {
            responseHeaders.add("content-type", type)
            sendResponseHeaders(200, promised)
            responseBody.write(sent.toByteArray())
            responseBody.flush()
            close()
        }

        private fun HttpExchange.form() = requestBody.readBytes().decodeToString().split("&").associate {
            val (k, v) = it.split("=", limit = 2)
            k to URLDecoder.decode(v, "UTF-8")
        }
    }
}
