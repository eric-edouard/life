package com.ericedouard.life.pictures

import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.connector.LifeTokens
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import kotlinx.serialization.json.addJsonObject
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okio.Buffer
import java.io.IOException
import java.net.InetAddress
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

/**
 * A made-up Life on the phone's own loopback. A tool answers `says`' words for it, else the server's own shared fixture
 * of that name (`fixtures/wire/life/<tool>.json`), else a refusal; the archived chats are `ARCHIVED_CHATS`, and `fetch <id>` is what one ref opens. `voice` is its voice
 * server's answers by path; none: the phone is not paired with one.
 */
class MadeUpLife(
    private val says: Map<String, String> = mapOf("read_life_conversation" to MadeUpDay.thread),
    private val voice: Map<String, String> = emptyMap(),
    /** What its voice server refuses with a 503, by path. */
    private val voiceRefuses: Map<String, String> = emptyMap(),
    /** What Life answers to a plain request, by path. */
    private val plain: Map<String, String> = emptyMap(),
    /** The page of his thread before the newest one, given after a while. */
    private val older: String? = null,
    /** Why it takes no file; null: it takes each one. */
    private val refusesFiles: String? = null,
    /** What `/plugin-chat` routes answer; null returns 204. */
    private val pluginChat: ((RecordedRequest) -> MockResponse)? = null,
    /** Optional custom response (e.g. SSE progress stream) for `answer_request_for_owner`. */
    private val onAnswer: ((RecordedRequest) -> MockResponse)? = null,
    /** Optional dynamic response for `read_life_conversation` (e.g. advancing cards to closed/remainder after answers). */
    private val onRead: (() -> String)? = null,
    /** What `/live-voice` routes answer; null returns 204. */
    private val liveVoice: ((RecordedRequest) -> MockResponse)? = null,
    /** Optional dynamic MCP tool override returning (text, isError); null falls back to `says` / fixtures. */
    private val onTool: ((tool: String, body: String) -> Pair<String, Boolean>?)? = null,
    /** The calls it never answers: each is held until this closes. */
    private val holds: (tool: String, body: String) -> Boolean = { _, _ -> false },
    /** While true, a proxy answers for a computer it cannot reach; false again, and it is back. */
    private val isAway: () -> Boolean = { false },
) : AutoCloseable {
    /** The arguments of each answer he gave to a card. */
    val answers = CopyOnWriteArrayList<String>()

    /** The body of each sign-in the phone sent. */
    val signIns = CopyOnWriteArrayList<String>()

    /** Events told via [tell], kept in order and replayed by cursor so an abandoned held poll never steals from a live one. */
    private val newsLock = Object()
    private val toldEvents = mutableListOf<Pair<String?, String>>()
    private var isClosed = false

    /** Appends `events` (an `events/poll` result) and wakes every waiting poll past its cursor. */
    fun tell(events: String) {
        val cursor = runCatching { Json.parseToJsonElement(events).jsonObject["cursor"]?.jsonPrimitive?.contentOrNull }.getOrNull()
        synchronized(newsLock) {
            toldEvents += cursor to events
            newsLock.notifyAll()
        }
    }

    private val server = MockWebServer().apply {
        dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (isAway()) return MockResponse(code = 503)
                if (request.url.encodedPath == "/sign-in") signIns += request.body?.utf8().orEmpty()
                val path = request.url.encodedPath
                if (path == "/plugin-chat" || path.startsWith("/plugin-chat/")) {
                    return pluginChat?.invoke(request) ?: MockResponse(code = 204)
                }
                if (path == "/live-voice" || path.startsWith("/live-voice/")) {
                    return liveVoice?.invoke(request) ?: MockResponse(code = 204)
                }
                val voicePath = path.removePrefix("/voice")
                voiceRefuses[voicePath]?.let {
                    return MockResponse.Builder().code(503).addHeader("content-type", "application/json").body(it).build()
                }
                (voice[voicePath] ?: (voice + plain)[path])?.let {
                    return MockResponse.Builder().addHeader("content-type", "application/json").addHeader("Life-Protocol", "1-1").body(it).build()
                }
                if (request.headers["mcp-method"] == "events/poll") {
                    val body = request.body?.utf8().orEmpty()
                    val params = runCatching { Json.parseToJsonElement(body).jsonObject["params"]?.jsonObject }.getOrNull()
                    return poll(
                        isHeld = params?.containsKey("wait") == true,
                        cursor = params?.get("cursor")?.jsonPrimitive?.contentOrNull,
                    )
                }
                if (request.url.encodedPath.startsWith("/files")) return when {
                    request.method == "GET" -> MockResponse.Builder().addHeader("content-type", "image/jpeg").body(Buffer().write(MadeUpFiles.photo)).build()
                    refusesFiles != null -> MockResponse.Builder().code(507).addHeader("content-type", "text/plain").body(refusesFiles).build()
                    else -> MockResponse.Builder().addHeader("content-type", "application/json")
                        .body("""{"id":"file_${request.body!!.sha256().hex()}","size":${request.bodySize}}""").build()
                }
                val tool = request.headers["mcp-name"] ?: return MockResponse(code = 404)
                val bodyText = request.body?.utf8().orEmpty()
                if (tool == "answer_request_for_owner") {
                    answers += bodyText
                    onAnswer?.invoke(request)?.let { return it }
                }
                if (holds(tool, bodyText)) synchronized(newsLock) { while (!isClosed) newsLock.wait() }
                onTool?.invoke(tool, bodyText)?.let { (customText, isErr) ->
                    val answer = buildJsonObject {
                        put("jsonrpc", "2.0")
                        put("id", 1)
                        putJsonObject("result") {
                            putJsonArray("content") { addJsonObject { put("type", "text"); put("text", JsonPrimitive(customText)) } }
                            if (isErr) put("isError", true)
                        }
                    }
                    return MockResponse.Builder().addHeader("content-type", "application/json").body(answer.toString()).build()
                }
                val isOlder = older != null && tool == "read_life_conversation" && "\"before\"" in bodyText
                if (isOlder) Thread.sleep(OLDER_MILLIS)
                val isArchived = tool == "read_chat_list" && "\"archived\":true" in bodyText
                val fetched = if (tool == "fetch") says.entries.firstOrNull { (key) -> key.startsWith("fetch ") && "\"${key.removePrefix("fetch ")}\"" in bodyText }?.value else null
                val text = if (isOlder) older else if (tool == "read_life_conversation" && onRead != null) onRead.invoke() else if (isArchived) says[ARCHIVED_CHATS] else fetched ?: says[tool] ?: fixture(tool)
                val answer = buildJsonObject {
                    put("jsonrpc", "2.0")
                    put("id", 1)
                    putJsonObject("result") {
                        putJsonArray("content") { addJsonObject { put("type", "text"); put("text", JsonPrimitive(text ?: "No made-up answer to $tool.")) } }
                        if (text == null) put("isError", true)
                    }
                }
                return MockResponse.Builder().addHeader("content-type", "application/json").body(answer.toString()).build()
            }
        }
        start(InetAddress.getByName("127.0.0.1"), 0)
    }

    /** What happened in his chats (`CHAT_CHANGES`, else nothing), replayed by cursor; a held poll waits until an event past `cursor` arrives. */
    private fun poll(isHeld: Boolean, cursor: String?): MockResponse {
        val result = if (!isHeld) {
            says[CHAT_CHANGES] ?: synchronized(newsLock) { """{"cursor":"made-up-${toldEvents.size}","events":[]}""" }
        } else {
            val deadline = System.nanoTime() + TimeUnit.MINUTES.toNanos(1)
            synchronized(newsLock) {
                val since = cursorIndex(cursor)
                while (toldEvents.size <= since && !isClosed) {
                    val remainingMs = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
                    if (remainingMs <= 0L) break
                    newsLock.wait(remainingMs)
                }
                toldEvents.getOrNull(since)?.second ?: """{"cursor":"${cursor ?: "made-up-${toldEvents.size}"}","events":[]}"""
            }
        }
        return MockResponse.Builder().addHeader("content-type", "application/json").body("""{"jsonrpc":"2.0","id":1,"result":$result}""").build()
    }

    /** Index in [toldEvents] of the next event after `cursor`. Must be called under [newsLock]. */
    private fun cursorIndex(cursor: String?): Int {
        if (cursor == null) return toldEvents.size
        cursor.removePrefix("made-up-").toIntOrNull()?.let { return it }
        val matched = toldEvents.indexOfLast { it.first == cursor }
        return if (matched >= 0) matched + 1 else 0
    }

    /** The phone paired with it, as a pairing that went through leaves it. */
    val credentials: LifeCredentials
        get() {
            val origin = "http://127.0.0.1:${server.port}"
            return LifeCredentials(
                LifeEndpoint(origin, "made-up-app", "$origin/token", "$origin/mcp"),
                LifeTokens("made-up-access", "made-up-refresh", expiresAt = Long.MAX_VALUE), UUID.randomUUID().toString(),
            )
        }

    val voicePairing: Pairing? get() = if (voice.isEmpty() && voiceRefuses.isEmpty()) null else Pairing("http://127.0.0.1:${server.port}/voice", "made-up-token-0001")

    /** The computer goes out of reach. */
    override fun close() {
        synchronized(newsLock) {
            isClosed = true
            newsLock.notifyAll()
        }
        server.close()
    }

    companion object {
        const val OLDER_MILLIS = 8_000L
        const val ARCHIVED_CHATS = "read_chat_list, archived"
        const val CHAT_CHANGES = "events/poll, chat.changed"

        /** Ask Life on, on an account the computer can run. */
        const val READY_AI = """{"effective":"Claude","instanceId":"claude"}"""

        /** `read_settings` with Ask Life as `askLife` says and the accounts read. The shared fixture alone never had an AI set up. */
        fun settings(askLife: String): String {
            val read = Json.parseToJsonElement(fixture("read_settings")!!).jsonObject
            val overview = Json.parseToJsonElement("""{"memory":{"provider":"Claude"},"askLife":$askLife,"agents":{"effective":"Claude"}}""")
            val step = Json.parseToJsonElement("""{"id":"agents","label":"AI accounts","section":"agents","canOpen":true,"status":"done"}""")
            val steps = read.getValue("macSteps").jsonArray.filter { it.jsonObject["id"] != JsonPrimitive("agents") } + step
            return JsonObject(read + mapOf("aiOverview" to overview, "macSteps" to JsonArray(steps))).toString()
        }

        fun fixture(name: String): String? = try {
            InstrumentationRegistry.getInstrumentation().context.assets.open("$name.json").use { it.readBytes().decodeToString() }
        } catch (_: IOException) {
            null
        }
    }
}
