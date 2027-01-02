package com.ericedouard.life.thread

import com.ericedouard.life.connector.ReadCache
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.MemoryRecords
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.MCPClient
import com.sun.net.httpserver.HttpExchange
import java.time.Instant
import java.util.Collections
import java.util.concurrent.ConcurrentLinkedDeque
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.io.path.createTempDirectory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertTrue

/** The thread over the app's own client, against a made-up Life scripted ask by ask: every error is one the app makes. */
internal class ThreadKit : AutoCloseable {
    val life = FakeLife()
    private val store = FakeLife.Memory(life.pair())
    private val home: LifeCredentials = store.held!!
    val records = MemoryRecords()
    private val dir = createTempDirectory().toFile()
    val reads = ReadCache(dir) { store.held?.pairingId }
    var clock: Instant = at(0)
    /** How long each try waited; `gate` holds them. */
    val pauses: MutableList<Long> = Collections.synchronizedList(mutableListOf())
    var pausing: suspend () -> Unit = {}

    /** The thread as Life reads it: the newest page, or the one asked by its cursor. */
    @Volatile var page: (JsonObject) -> String = { pageOf() }
    /** What each ask of his meets, in order; the last stays. */
    val script = ConcurrentLinkedDeque<Ask.() -> Unit>()

    class Sent(val arguments: JsonObject, val key: String?) {
        val words get() = arguments["words"]?.jsonPrimitive?.contentOrNull
        val isAsk get() = words != null || "files" in arguments
    }
    /** Every `ask_life`, and among them those with his words or files. */
    val calls: MutableList<Sent> = Collections.synchronizedList(mutableListOf())
    val asks: List<Sent> get() = synchronized(calls) { calls.filter { it.isAsk } }
    /** What Life answers to a call without words: his presence, that he opened the app, Stop. */
    var quiet: (JsonObject) -> String = { if ("stop" in it) """{"done":true}""" else "{}" }

    /** One ask on the wire, spoken by the test. */
    class Ask(private val exchange: HttpExchange, private val token: String) {
        private var isOpen = false
        private fun open() {
            if (isOpen) return
            exchange.responseHeaders.add("content-type", "text/event-stream")
            exchange.sendResponseHeaders(200, 0)
            isOpen = true
        }
        private fun event(json: String) {
            open()
            exchange.responseBody.write("data: $json\n\n".toByteArray())
            exchange.responseBody.flush()
        }
        fun line(line: String) =
            event("""{"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"$token","message":${Json.encodeToString(line)}}}""")
        fun end(result: String) {
            event("""{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":${Json.encodeToString(result)}}]}}""")
            exchange.close()
        }
        fun reply(entry: Int, text: String) = end("""{"kind":"reply","entry":$entry,"text":${Json.encodeToString(text)},"refs":[]}""")
        /** The stream Life opened ends with no result. (Closed before it opens, the HTTP client itself asks once more.) */
        fun drop() { open(); exchange.close() }
        fun fail(code: Int) = exchange.answer(code)
        fun refuse(why: String, kind: String) = exchange.answer(
            200, """{"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"type":"text","text":"$why"}],"_meta":{"life/refusal":"$kind"}}}""",
        )
    }

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val arguments = params["arguments"]!!.jsonObject
            if (params["name"]!!.jsonPrimitive.content == "ask_life") {
                val meta = params["_meta"]!!.jsonObject
                val sent = Sent(arguments, meta["life/answerKey"]?.jsonPrimitive?.content)
                val ask = Ask(exchange, meta["progressToken"]!!.jsonPrimitive.content)
                calls += sent
                if (!sent.isAsk) ask.end(quiet(arguments))
                else (if (script.size > 1) script.poll() else script.peek())!!.invoke(ask)
            } else {
                val text = Json.encodeToString(page(arguments))
                exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":$text}]}}""")
            }
        }
    }

    /** Out of reach: nothing listens where Life was. */
    var isAway = false
        set(value) {
            field = value
            store.held = if (value) home.copy(endpoint = home.endpoint.copy(origin = "http://127.0.0.1:1", resource = "http://127.0.0.1:1/mcp")) else home
        }

    fun api() = LifeAPI(MCPClient(store, actionIdleMillis = 5_000), home.pairingId)

    /** The app started: its models over what the phone kept. */
    fun model(scope: CoroutineScope, idleMillis: Long = 5_000): ThreadModel {
        val client = MCPClient(store, actionIdleMillis = idleMillis)
        val answers = Answers(
            { _, _, _, _ -> error("no card here") }, MemoryRecords(), { store.held?.pairingId }, scope, { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled },
        )
        return ThreadModel(
            { store.held?.let { LifeAPI(client, it.pairingId) } }, answers, scope, records, reads, now = { clock }, pause = { pauses += it; delay(1); pausing() },
        )
    }

    /** `test` over a model on one thread; what still runs at its end is let go. */
    fun run(idleMillis: Long = 5_000, test: suspend CoroutineScope.(ThreadModel) -> Unit) = runBlocking {
        val job = Job()
        try {
            val scope = CoroutineScope(coroutineContext + job)
            scope.test(model(scope, idleMillis))
        } finally {
            job.cancel()
        }
    }

    override fun close() {
        life.close()
        dir.deleteRecursively()
    }

    companion object {
        /** `minutes` after ten on a made-up day. */
        fun at(minutes: Long): Instant = Instant.parse("2026-03-01T10:00:00Z").plusSeconds(minutes * 60)

        fun entry(id: Int, minutes: Long = id.toLong(), more: String = "") = """{"kind":"entry","id":$id,"at":"${at(minutes)}"${if (more.isEmpty()) "" else ",$more"}}"""
        fun asked(id: Int, words: String, answer: String? = null, more: String = "", minutes: Long = id.toLong()) =
            entry(id, minutes, listOfNotNull(""""words":"$words"""", answer?.let { """"answer":"$it"""" }, more.ifEmpty { null }).joinToString(","))

        fun pageOf(vararg entries: String, more: String = "") = """{"items":[${entries.joinToString(",")}]${if (more.isEmpty()) "" else ",$more"}}"""

        suspend fun until(what: String, isSo: () -> Boolean) {
            repeat(1_000) {
                if (isSo()) return
                delay(5)
            }
            assertTrue("Never came: $what", isSo())
        }

        fun CountDownLatch.hold() = check(await(10, TimeUnit.SECONDS)) { "held too long" }
    }
}
