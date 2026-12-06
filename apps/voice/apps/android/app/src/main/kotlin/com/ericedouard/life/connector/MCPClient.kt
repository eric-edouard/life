package com.ericedouard.life.connector

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit

/** Where the credentials are kept: the app's private preferences (`Store`), or memory in a test. */
interface TokenStore {
    fun load(): LifeCredentials?
    fun save(credentials: LifeCredentials?)
}

/**
 * One call to Life's connector, as the iPhone makes it (`LifeConnector/MCPClient.swift`): a POST of JSON-RPC
 * `tools/call` to `<origin>/mcp`, answered as JSON or as an event stream (progress, then the result). Nothing outside
 * this file knows JSON-RPC or SSE. No retry inside, except one after a 401 with a fresh token. Life replaces the
 * refresh token each time it is used, so refreshes go one at a time (`refreshing`).
 */
class MCPClient(
    private val store: TokenStore,
    private val oauth: LifeOAuth = LifeOAuth(),
    private val http: OkHttpClient = LifeOAuth.defaultHttp,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val refreshing = Mutex()

    /**
     * The tool's answer text (JSON, as the tool wrote it). `onProgress` gets each progress message of the stream.
     * `answerKey` is the one key of one tap of his, the same on every repeat of it: Life answers a repeat with the
     * first answer's result.
     */
    suspend fun call(
        tool: String,
        arguments: JsonObject = JsonObject(emptyMap()),
        answerKey: String? = null,
        onProgress: ((String) -> Unit)? = null,
    ): String = withContext(Dispatchers.IO) {
        val progressToken = onProgress?.let { UUID.randomUUID().toString() }
        val body = envelope(tool, arguments, progressToken, answerKey)
        // One pairing for the whole call, its retry included: never a later pairing's bearer.
        val pairing = store.load()?.endpoint ?: throw LifeError.NotPaired
        var bearer = bearer(pairing, rejected = null)
        // A read gives up after its silence; a call with progress after an idle stretch: its progress keeps it alive.
        val client = http.newBuilder()
            .callTimeout(0, TimeUnit.SECONDS)
            .readTimeout(if (onProgress == null) READ_TIMEOUT_SECONDS else ACTION_IDLE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .build()
        repeat(2) { attempt ->
            val request = Request.Builder().url("${pairing.origin}/mcp")
                .post(body.toRequestBody("application/json".toMediaType()))
                .header("authorization", "Bearer $bearer")
                .header("accept", "application/json, text/event-stream")
                .header("mcp-protocol-version", PROTOCOL_VERSION)
                .header("mcp-method", "tools/call")
                .header("mcp-name", tool)
                .build()
            val response = try {
                client.newCall(request).execute()
            } catch (e: IOException) {
                throw LifeError.Unreachable(e.message)
            }
            response.use {
                if (it.code == 401) {
                    if (attempt == 1) throw LifeError.NotPaired
                    bearer = bearer(pairing, rejected = bearer)
                    return@repeat
                }
                if (it.code !in 200..299) throw LifeError.Failed("Life answered ${it.code}.")
                val isStream = it.header("content-type")?.contains("text/event-stream") == true
                val source = it.body.source()
                if (!isStream) {
                    return@withContext message(source.readUtf8(), progressToken, onProgress)
                        ?: throw LifeError.Failed("Life's answer holds no result.")
                }
                val events = SSEParser()
                try {
                    while (true) {
                        val line = source.readUtf8Line() ?: break
                        val event = events.feed(line) ?: continue
                        message(event, progressToken, onProgress)?.let { result -> return@withContext result }
                    }
                } catch (e: IOException) {
                    throw LifeError.StreamDropped
                }
                throw LifeError.StreamDropped
            }
        }
        throw LifeError.NotPaired
    }

    /** The bearer of `pairing`: the access token held, or a fresh one when it nears its end or Life refused it. */
    private suspend fun bearer(pairing: LifeEndpoint, rejected: String?): String = refreshing.withLock {
        val held = store.load()?.takeIf { it.endpoint == pairing } ?: throw LifeError.NotPaired
        // Another call already refreshed past the rejected token, or it still has a minute: it holds.
        val isFresh = if (rejected == null) held.tokens.expiresAt - now() >= MARGIN_MILLIS else held.tokens.access != rejected
        if (isFresh) return@withLock held.tokens.access
        val tokens = try {
            oauth.refresh(held)
        } catch (e: LifeError.NotPaired) {
            store.save(null)
            throw e
        }
        // Kept only while this pairing still holds: a refresh never brings back the last one.
        if (store.load()?.endpoint == pairing) store.save(held.copy(tokens = tokens))
        tokens.access
    }

    companion object {
        const val PROTOCOL_VERSION = "2026-07-28"
        const val READ_TIMEOUT_SECONDS = 10L
        const val ACTION_IDLE_TIMEOUT_SECONDS = 15L
        private const val MARGIN_MILLIS = 60_000L
        private val json = Json { ignoreUnknownKeys = true }

        fun envelope(tool: String, arguments: JsonObject, progressToken: String?, answerKey: String?): String =
            buildJsonObject {
                put("jsonrpc", "2.0")
                put("id", 1)
                put("method", "tools/call")
                putJsonObject("params") {
                    put("name", tool)
                    put("arguments", arguments)
                    putJsonObject("_meta") {
                        putJsonObject("io.modelcontextprotocol/clientCapabilities") {}
                        putJsonObject("io.modelcontextprotocol/clientInfo") {
                            put("name", "Life for Android")
                            put("version", "1")
                        }
                        put("io.modelcontextprotocol/protocolVersion", PROTOCOL_VERSION)
                        progressToken?.let { put("progressToken", it) }
                        answerKey?.let { put("life/answerKey", it) }
                    }
                }
            }.toString()

        /** One JSON-RPC message: a progress of ours goes to `onProgress`; the result gives the tool's text. Null: neither. */
        fun message(text: String, progressToken: String?, onProgress: ((String) -> Unit)?): String? {
            val message = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull()
                ?: throw LifeError.Failed("Life's answer is not JSON-RPC.")
            val params = message["params"] as? JsonObject
            if (message["method"]?.jsonPrimitive?.contentOrNull == "notifications/progress") {
                val words = params?.get("message")?.jsonPrimitive?.contentOrNull
                if (words != null && params["progressToken"]?.jsonPrimitive?.contentOrNull == progressToken) {
                    onProgress?.invoke(words)
                }
                return null
            }
            (message["error"] as? JsonObject)?.let {
                throw LifeError.Failed(it["message"]?.jsonPrimitive?.contentOrNull ?: "Life answered an error.")
            }
            val result = message["result"] as? JsonObject ?: return null
            if (message["id"]?.jsonPrimitive?.intOrNull != 1) return null
            val content = result["content"]?.jsonArray?.firstOrNull() as? JsonObject
            val text = content?.get("text")?.jsonPrimitive?.contentOrNull ?: return null
            if (result["isError"]?.jsonPrimitive?.booleanOrNull == true) throw LifeError.Refused(text)
            return text
        }
    }
}

/** A server-sent event stream, line by line (`SSE.swift`): the `data:` lines of an event joined by newlines, ended by
 * a blank line. Comments and other fields are skipped; an event cut before its blank line is never given. */
class SSEParser {
    private val data = mutableListOf<String>()

    fun feed(raw: String): String? {
        val line = raw.removeSuffix("\r")
        if (line.isEmpty()) return data.takeIf { it.isNotEmpty() }?.joinToString("\n").also { data.clear() }
        if (line.startsWith("data:")) data += line.removePrefix("data:").removePrefix(" ")
        return null
    }
}
