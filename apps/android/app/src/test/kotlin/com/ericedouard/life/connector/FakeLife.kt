package com.ericedouard.life.connector

import com.ericedouard.life.LifePairing
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.net.InetSocketAddress
import java.net.URLDecoder

/** A made-up Life on the loopback, answering as `oauth.ts` and `/mcp` do. Tests swap `mcp` and `token` to misbehave. */
class FakeLife : AutoCloseable {
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    val origin = "http://127.0.0.1:${server.address.port}"
    var accessToken = "access-1"
    var refreshes = 0
    var challenge: String? = null
    @Volatile var approval: Map<String, String> = emptyMap()

    /** Each `/mcp` body received, in order. */
    val bodies = mutableListOf<String>()

    /** What a tool answers (its text); `mcp` replaces the whole exchange. */
    var answer: (tool: String) -> String = { """{"ok":true}""" }
    var mcp: ((HttpExchange, String) -> Unit)? = null
    var token: ((HttpExchange, Map<String, String>) -> Unit)? = null
    var discovery: String? = null

    class Memory(var held: LifeCredentials? = null) : TokenStore, MemoryAnswerKeys() {
        override fun load() = held
        override fun save(credentials: LifeCredentials) { held = credentials }
        override fun swap(pairingId: String, credentials: LifeCredentials?): Boolean {
            if (held?.pairingId != pairingId) return false
            held = credentials
            return true
        }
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
        server.createContext("/mcp") {
            if (it.requestHeaders.getFirst("authorization") != "Bearer $accessToken") return@createContext it.answer(401)
            val body = it.requestBody.readBytes().decodeToString().also(bodies::add)
            mcp?.let { custom -> return@createContext custom(it, body) }
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val text = Json.encodeToString(answer(params["name"]!!.jsonPrimitive.content))
            val result = """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":$text}]}}"""
            val token = params["_meta"]!!.jsonObject["progressToken"]?.jsonPrimitive?.content
                ?: return@createContext it.answer(200, result)
            val progress = """{"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"$token","message":"{\"kind\":\"thinking\"}"}}"""
            it.answer(200, ": hi\n\ndata: $progress\n\ndata: $result\n\n", "text/event-stream")
        }
        server.start()
    }

    /** The `_meta` of the `index`th `/mcp` call. */
    fun meta(index: Int) = Json.parseToJsonElement(bodies[index]).jsonObject["params"]!!.jsonObject["_meta"]!!.jsonObject

    override fun close() = server.stop(0)

    companion object {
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

/** Answer keys in memory, as `Store` keeps them on disk. */
open class MemoryAnswerKeys : com.ericedouard.life.thread.AnswerKeys {
    val keys = mutableMapOf<String, String>()
    override fun keyOf(pairingId: String, ref: String, option: String) =
        keys.getOrPut("$pairingId/$ref/$option") { java.util.UUID.randomUUID().toString() }
    override fun forget(pairingId: String, ref: String, option: String) { keys.remove("$pairingId/$ref/$option") }
}
