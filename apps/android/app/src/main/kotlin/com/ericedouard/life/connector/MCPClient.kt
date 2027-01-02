package com.ericedouard.life.connector

import com.ericedouard.life.BuildConfig
import com.ericedouard.life.maclink.MacLinkAddress
import com.ericedouard.life.maclink.HeldAnswer
import com.ericedouard.life.maclink.MacLinkDropped
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.Headers
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.EOFException
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.UUID
import java.util.concurrent.TimeUnit

/** Where the credentials are kept: the app's private preferences (`PairingStore`), or memory in a test. */
interface TokenStore {
    fun load(): LifeCredentials?

    /** A new pairing, replacing whatever was held. */
    fun save(credentials: LifeCredentials)

    /** Replaces (or, null, clears) the held credentials only while they are still pairing `pairingId`'s, in one step:
     * a refresh or a refusal of an earlier pairing never touches a newer one. Whether it did. */
    fun swap(pairingId: String, credentials: LifeCredentials): Boolean
}

/**
 * One call to Life's connector, as the iPhone makes it (`LifeConnector/MCPClient.swift`): a POST of JSON-RPC
 * `tools/call` to `<origin>/mcp`, answered as JSON or as an event stream (progress, then the result). Nothing outside
 * this file knows JSON-RPC or SSE. No retry inside, except one after a 401 with a fresh token. Life replaces the
 * refresh token each time it is used, so refreshes go one at a time (`refreshing`). Every failure is a `LifeError`.
 */
class MCPClient(
    private val store: TokenStore,
    private val http: (MacLinkAddress?) -> OkHttpClient = LifeOAuth.directHttp,
    private val oauth: LifeOAuth = LifeOAuth(http),
    private val now: () -> Long = System::currentTimeMillis,
    private val actionIdleMillis: Long = ACTION_IDLE_TIMEOUT_MILLIS,
    /** A made-up Life on this phone may be given secrets with no Mac link. Never in the app he uses: any other app may
     * listen there. */
    private val trustsLoopback: Boolean = BuildConfig.DEBUG,
) {


    /**
     * The tool's answer text (JSON, as the tool wrote it), from pairing `pairingId` and no other: once the phone is
     * paired again, the call is refused, not sent. `onProgress` gets each progress message of the stream. `answerKey`
     * is the one key of one tap of his, the same on every repeat of it: Life answers a repeat with the first answer's
     * result. `isChange`: once it went, no answer is `StreamDropped`, never proof that it did not run.
     * `isFromChat`: his Send on a chat page's own draft (`AnswerRequest`).
     * `silenceSeconds`: how long Life may take before each word; null, the usual for a call with progress or without.
     */
    suspend fun call(
        pairingId: String,
        tool: String,
        arguments: JsonObject = JsonObject(emptyMap()),
        answerKey: String? = null,
        isChange: Boolean = answerKey != null,
        silenceSeconds: Long? = null,
        isSecret: Boolean = false,
        isFromChat: Boolean = false,
        onProgress: ((String) -> Unit)? = null,
    ): String {
        val progressToken = onProgress?.let { UUID.randomUUID().toString() }
        // A read gives up after its silence; a call with progress after an idle stretch: its progress keeps it alive.
        val silence = silenceSeconds?.let { it * 1000 } ?: if (onProgress == null) READ_TIMEOUT_SECONDS * 1000 else actionIdleMillis
        return post(pairingId, envelope(tool, arguments, progressToken, answerKey, isFromChat), tool, silence, progressToken, isTap = answerKey != null, isChange, isSecret, onProgress)
    }

    /** One `events/poll` of event `name` past `cursor` (null: from now), its result as JSON: at once on news, else once
     * `waitMillis` passed (0: at once either way). A quiet poll is no sleeping computer, so its silence may last as long. */
    suspend fun poll(pairingId: String, name: String, cursor: String?, waitMillis: Long): String =
        post(pairingId, pollEnvelope(name, cursor, waitMillis), tool = null, silenceMillis = waitMillis + POLL_MARGIN_MILLIS)

    /** The one request path to `/mcp`: `tool` null for a poll. */
    private suspend fun post(
        pairingId: String, body: String, tool: String?, silenceMillis: Long, progressToken: String? = null, isTap: Boolean = false,
        isChange: Boolean = false, isSecret: Boolean = false, onProgress: ((String) -> Unit)? = null,
    ): String = withContext(Dispatchers.IO) {
        failingAsLifeError {
            val pairing = store.load()?.takeIf { it.pairingId == pairingId }?.endpoint ?: throw LifeError.NotPaired
            if (isSecret && pairing.macLink == null && !(trustsLoopback && pairing.origin.toHttpUrl().host == "127.0.0.1")) {
                throw LifeError.Failed(NOT_ENCRYPTED, hasGone = false)
            }
            var bearer = bearer(pairingId, rejected = null)
            // Whether Life may have the call: once its first byte is written, no answer is no proof that a tap of his did not run.
            var hasGone = false
            val client = http(pairing.macLink).newBuilder()
                .callTimeout(0, TimeUnit.SECONDS)
                .readTimeout(silenceMillis, TimeUnit.MILLISECONDS)
                .eventListener(object : EventListener() {
                    override fun requestHeadersStart(call: Call) { hasGone = true }
                })
                .build()
            val canRetryDrop = onProgress == null && !isChange && !isTap && (tool == null || tool in IDEMPOTENT_READ_TOOLS)
            var retriedDrop = false
            var refreshedBearer = false
            var attempts = 0
            while (attempts++ < 3) {
                hasGone = false
                val request = Request.Builder().url("${pairing.origin}/mcp")
                    .post(body.toRequestBody("application/json".toMediaType()))
                    .header("authorization", "Bearer $bearer")
                    .header("accept", "application/json, text/event-stream")
                    .header("mcp-protocol-version", PROTOCOL_VERSION)
                    .header("mcp-method", if (tool == null) "events/poll" else "tools/call")
                    .apply { if (tool != null) header("mcp-name", tool) else tag(HeldAnswer::class.java, HeldAnswer) }
                    .build()
                val exchange = {
                    val response = try {
                        client.newCall(request).execute()
                    } catch (e: IOException) {
                        if (canRetryDrop && !retriedDrop && isRetryableDrop(e)) throw RetryDrop()
                        // A phone the computer refused ran nothing, though its first bytes may have left before the refusal came.
                        val known = LifeError.of(e)
                        throw if (hasGone && isChange && known != LifeError.UnknownPhone) cut(e, isTap) else known
                    }
                    response.use { read(it, progressToken, isTap, onProgress) }
                }
                // A read ends with the screen that asked; a tap of his or a change goes on, so it is never cut half sent.
                val result = try {
                    if (isChange) exchange() else runInterruptible { exchange() }
                } catch (_: RetryDrop) {
                    currentCoroutineContext().ensureActive()
                    retriedDrop = true
                    continue
                } catch (e: LifeError) {
                    // Stopped here, not by Life: he opened a page or left. That is no failure to report.
                    if (!isChange) currentCoroutineContext().ensureActive()
                    throw e
                }
                if (result != null) return@failingAsLifeError result
                if (refreshedBearer) throw LifeError.UnknownPhone
                refreshedBearer = true
                bearer = bearer(pairingId, rejected = bearer)
            }
            throw LifeError.UnknownPhone
        }
    }

    /** What Life answered to a plain request. */
    class Reply(val code: Int, val text: String, private val headers: Headers) {
        fun header(name: String): String? = headers[name]
    }

    /** One plain request to Life at `path`: a read or, with `body`, his answer. Sent once: neither a redirect nor a refused
     * token repeats it, and a refusal ends nothing, as the next call finds out why. `seconds`: how long it may take.
     * `isSecret`: it leaves this phone over the Mac link alone, encrypted to his computer. `endsWithCaller`: a body that
     * only reads, cut the moment its caller is cancelled. */
    suspend fun exchange(
        pairingId: String,
        path: String,
        body: String? = null,
        seconds: Long = READ_TIMEOUT_SECONDS,
        isSecret: Boolean = false,
        refusal: String = NOT_ENCRYPTED,
        endsWithCaller: Boolean = false,
    ): Reply = withContext(Dispatchers.IO) {
        failingAsLifeError {
            val (link, request) = plain(pairingId, path, body, refusal = refusal.takeIf { isSecret })
            val client = link.newBuilder().callTimeout(seconds, TimeUnit.SECONDS).readTimeout(seconds, TimeUnit.SECONDS).build()
            val canRetryDrop = body == null
            var retriedDrop = false
            var attempts = 0
            while (attempts++ < 2) {
                val call = client.newCall(request)
                val send = {
                    val response = try {
                        call.execute()
                    } catch (e: IOException) {
                        if (canRetryDrop && !retriedDrop && isRetryableDrop(e)) throw RetryDrop()
                        throw e
                    }
                    response.use { answer ->
                        val source = answer.body.source()
                        if (source.request(MAX_PLAIN_BYTES + 1)) throw LifeError.Failed("Life's answer is too long.")
                        Reply(answer.code, source.readUtf8(), answer.headers)
                    }
                }
                // His answer goes on when its screen closes, so it is never cut half sent.
                try {
                    return@failingAsLifeError when {
                        endsWithCaller -> call.endingWithCaller(send)
                        body != null -> send()
                        else -> runInterruptible { send() }
                    }
                } catch (_: RetryDrop) {
                    currentCoroutineContext().ensureActive()
                    retriedDrop = true
                }
            }
            throw LifeError.Unreachable
        }
    }

    /**
     * A streaming or binary answer of Life's over the Mac link alone (`refusal`: shown when not paired by Mac link).
     * Ends when its caller cancels (cancelling the underlying OkHttp call) or after `idleSeconds` of silence.
     * Retries once after a 401 with a refreshed bearer token before invoking `read`.
     */
    suspend fun <T> watch(
        pairingId: String,
        path: String,
        idleSeconds: Long,
        refusal: String,
        retryOnDrop: Boolean = true,
        read: (Response) -> T,
    ): T = stream(pairingId, path, idleSeconds, refusal, retryOnDrop, read)

    /**
     * A long-lived stream from Life at `path`. When `refusal != null`, requires the Mac link (or debug loopback).
     * Cancels the underlying OkHttp call on coroutine cancellation and retries once after a 401, or after a pre-header drop when `retryOnDrop` is true.
     */
    suspend fun <T> stream(
        pairingId: String,
        path: String,
        idleSeconds: Long,
        refusal: String? = null,
        retryOnDrop: Boolean = true,
        read: (Response) -> T,
    ): T = withContext(Dispatchers.IO) {
        failingAsLifeError {
            val pairing = store.load()?.takeIf { it.pairingId == pairingId }?.endpoint ?: throw LifeError.NotPaired
            val url = "${pairing.origin}$path".toHttpUrl()
            if (refusal != null && pairing.macLink == null && !(trustsLoopback && url.host == "127.0.0.1")) {
                throw LifeError.Failed(refusal, hasGone = false)
            }
            val client = http(pairing.macLink).newBuilder()
                .callTimeout(0, TimeUnit.SECONDS)
                .readTimeout(idleSeconds, TimeUnit.SECONDS)
                .build()
            var bearer = bearer(pairingId, rejected = null)
            var retriedDrop = false
            var refreshedBearer = false
            var attempts = 0
            while (attempts++ < 3) {
                val request = Request.Builder().url(url)
                    .header("authorization", "Bearer $bearer")
                    .tag(HeldAnswer::class.java, HeldAnswer)
                    .build()
                val call = client.newCall(request)
                val answer = try {
                    coroutineScope {
                        val ending = launch(start = CoroutineStart.UNDISPATCHED) {
                            try {
                                awaitCancellation()
                            } finally {
                                call.cancel()
                            }
                        }
                        try {
                            val response = try {
                                call.execute()
                            } catch (e: IOException) {
                                currentCoroutineContext().ensureActive()
                                if (retryOnDrop && !retriedDrop && isRetryableDrop(e)) throw RetryDrop()
                                throw LifeError.of(e)
                            }
                            response.use { response ->
                                if (response.code == 401) null else Answered(read(response))
                            }
                        } catch (e: IOException) {
                            currentCoroutineContext().ensureActive()
                            throw LifeError.of(e)
                        } catch (e: LifeError) {
                            currentCoroutineContext().ensureActive()
                            throw e
                        } finally {
                            ending.cancel()
                        }
                    }
                } catch (_: RetryDrop) {
                    currentCoroutineContext().ensureActive()
                    retriedDrop = true
                    continue
                }
                if (answer != null) return@failingAsLifeError answer.value
                if (refreshedBearer) throw LifeError.UnknownPhone
                refreshedBearer = true
                bearer = bearer(pairingId, rejected = bearer)
            }
            throw LifeError.UnknownPhone
        }
    }

    /** Builds a bearer-authenticated request; when `refusal != null`, requires the Mac link (or debug loopback). */
    private suspend fun plain(pairingId: String, path: String, body: String?, refusal: String?): Pair<OkHttpClient, Request> {
        val pairing = store.load()?.takeIf { it.pairingId == pairingId }?.endpoint ?: throw LifeError.NotPaired
        val url = "${pairing.origin}$path".toHttpUrl()
        if (refusal != null && pairing.macLink == null && !(trustsLoopback && url.host == "127.0.0.1")) {
            throw LifeError.Failed(refusal, hasGone = false)
        }
        val request = Request.Builder().url(url).header("authorization", "Bearer ${bearer(pairingId, rejected = null)}")
            .apply { body?.let { post(it.toRequestBody("application/json".toMediaType())) } }.build()
        return http(pairing.macLink) to request
    }

    /**
     * One HTTP request at `path` under this pairing, outside the tools: a file sent or read. `read` gets Life's yes. It
     * has no limit in all, only on how long no byte moves; asked once more after a 401, its body written again. Life's
     * reason for a no is `Failed`'s; a proxy's for a computer it cannot reach, `Unreachable`. Stopped, it is cut.
     */
    suspend fun <T> exchange(
        pairingId: String,
        path: String,
        ask: Request.Builder.() -> Request.Builder,
        cancelCallOnCancel: Boolean = false,
        read: (Response) -> T,
    ): T = withContext(Dispatchers.IO) {
        failingAsLifeError {
            val pairing = store.load()?.takeIf { it.pairingId == pairingId }?.endpoint ?: throw LifeError.NotPaired
            var hasGone = false
            val client = http(pairing.macLink).newBuilder()
                .callTimeout(0, TimeUnit.SECONDS).readTimeout(FILE_IDLE_SECONDS, TimeUnit.SECONDS).writeTimeout(FILE_IDLE_SECONDS, TimeUnit.SECONDS)
                .eventListener(object : EventListener() {
                    override fun requestHeadersStart(call: Call) { hasGone = true }
                })
                .build()
            var bearer = bearer(pairingId, rejected = null)
            var retriedDrop = false
            var refreshedBearer = false
            var attempts = 0
            while (attempts++ < 3) {
                hasGone = false
                val request = Request.Builder().url("${pairing.origin}$path").ask().header("authorization", "Bearer $bearer").build()
                val canRetryDrop = request.method == "GET"
                val answer = try {
                    if (cancelCallOnCancel) {
                        val call = client.newCall(request)
                        coroutineScope {
                            val ending = launch(start = CoroutineStart.UNDISPATCHED) {
                                try {
                                    awaitCancellation()
                                } finally {
                                    call.cancel()
                                }
                            }
                            try {
                                val response = try {
                                    call.execute()
                                } catch (e: IOException) {
                                    currentCoroutineContext().ensureActive()
                                    if (canRetryDrop && !retriedDrop && isRetryableDrop(e)) throw RetryDrop()
                                    throw e
                                }
                                response.use {
                                    when {
                                        it.code == 401 -> null
                                        it.code !in 200..299 -> throw refusal(it)
                                        else -> Answered(read(it))
                                    }
                                }
                            } finally {
                                ending.cancel()
                            }
                        }
                    } else {
                        runInterruptible {
                            val response = try {
                                client.newCall(request).execute()
                            } catch (e: IOException) {
                                if (canRetryDrop && !retriedDrop && isRetryableDrop(e)) throw RetryDrop()
                                throw e
                            }
                            response.use {
                                when {
                                    it.code == 401 -> null
                                    it.code !in 200..299 -> throw refusal(it)
                                    else -> Answered(read(it))
                                }
                            }
                        }
                    }
                } catch (_: RetryDrop) {
                    currentCoroutineContext().ensureActive()
                    retriedDrop = true
                    continue
                } catch (e: IOException) {
                    currentCoroutineContext().ensureActive()
                    val known = LifeError.of(e)
                    throw if (hasGone && known == LifeError.Unreachable) LifeError.StreamDropped else known
                }
                if (answer != null) return@failingAsLifeError answer.value
                if (refreshedBearer) throw LifeError.UnknownPhone
                refreshedBearer = true
                bearer = bearer(pairingId, rejected = bearer)
            }
            throw LifeError.UnknownPhone
        }
    }

    /** Runs `exchange` over this call, cut as the caller is cancelled: a blocked socket read hears no interrupt. */
    private suspend fun <T> Call.endingWithCaller(exchange: () -> T): T = coroutineScope {
        val ending = launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                this@endingWithCaller.cancel()
            }
        }
        try {
            exchange()
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw e
        } finally {
            ending.cancel()
        }
    }

    private class Answered<T>(val value: T)
    private class RetryDrop : Exception()

    /** Why Life would not: its own few words, never a proxy's page. */
    private fun refusal(response: Response): LifeError = refusalOf(response)

    /** Why a call that went has no answer: it may have run. A tap of his that Life left in silence is told apart from a
     * connection that broke, on every client alike (`SocketTimeoutException`): only a break is worth repeating. */
    private fun cut(error: IOException, isTap: Boolean): LifeError =
        if (isTap && error is SocketTimeoutException) LifeError.TimedOut else LifeError.StreamDropped

    /** The answer's result; null for a 401. */
    private fun read(response: Response, progressToken: String?, isTap: Boolean, onProgress: ((String) -> Unit)?): String? {
        if (response.code == 401) return null
        if (response.code !in 200..299) throw LifeError.Failed("Life answered ${response.code}.", response.code)
        val isStream = response.header("content-type")?.contains("text/event-stream") == true
        try {
            val source = response.body.source()
            if (!isStream) {
                return message(source.readUtf8(), progressToken, onProgress)
                    ?: throw LifeError.Failed("Life's answer holds no result.")
            }
            val events = SSEParser()
            while (true) {
                val line = source.readUtf8Line() ?: break
                val event = events.feed(line) ?: continue
                message(event, progressToken, onProgress)?.let { return it }
            }
        } catch (e: IOException) {
            throw cut(e, isTap)
        }
        throw LifeError.StreamDropped
    }

    /** The bearer of pairing `pairingId`: the access token held, or a fresh one when it nears its end or Life refused
     * it. A refresh is kept only while that pairing still holds; a refusal never clears it. */
    internal suspend fun bearer(pairingId: String, rejected: String?): String = refreshing.withLock {
        val held = store.load()?.takeIf { it.pairingId == pairingId } ?: throw LifeError.NotPaired
        // Another call already refreshed past the rejected token, or it still has a minute: it holds.
        val isFresh = if (rejected == null) held.tokens.expiresAt - now() >= MARGIN_MILLIS else held.tokens.access != rejected
        if (isFresh) return@withLock held.tokens.access
        val tokens = try {
            oauth.refresh(held)
        } catch (e: LifeError.UnknownPhone) {
            if (store.load()?.pairingId != pairingId) throw LifeError.NotPaired
            throw e
        } catch (e: LifeError.Failed) {
            // The call itself never left: nothing of his may have gone.
            throw if (e.isGateways) LifeError.Unreachable else LifeError.Failed(NOT_SIGNED_IN, hasGone = false)
        }
        if (!store.swap(pairingId, held.copy(tokens = tokens))) throw LifeError.NotPaired
        tokens.access
    }

    companion object {
        private val refreshing = Mutex()
        /** Pure, zero-inference phone connector read tools safe to retry once if a stale connection drops before an answer.
         * Fails closed on all unknown tools and explicitly excludes `read_hey_life_request_end` (starts LLM inference). */
        internal val IDEMPOTENT_READ_TOOLS: Set<String> = setOf(
            "fetch",
            "read_agent_work",
            "read_chat_list",
            "read_connected_lives",
            "read_design_catalog",
            "read_hey_life_readiness",
            "read_instructions",
            "read_integrations",
            "read_life_calendar_appointment",
            "read_life_conversation",
            "read_matter",
            "read_message_versions",
            "read_messaging_chat_page",
            "read_model_spending",
            "read_next_calendar_event",
            "read_pending_owner_requests",
            "read_people_and_organization_pictures",
            "read_people_and_organizations",
            "read_registered_agents",
            "read_screen_words_today",
            "read_settings",
            "read_system_resource_samples",
            "read_voice_note_transcript",
            "search_chat_messages",
            "search_phone",
        )

        /** Whether `error` is a pre-header connection drop safe to retry once on an idempotent read. */
        internal fun isRetryableDrop(error: IOException): Boolean =
            error is MacLinkDropped || error is EOFException || (error.javaClass == IOException::class.java && error.cause is EOFException)

        /** Why Life would not: its own few words, never a proxy's page. */
        internal fun refusalOf(response: Response): LifeError {
            val status = LifeError.Failed("Life answered ${response.code}.", response.code)
            if (status.isGateways) return LifeError.Unreachable
            val words = response.peekBody(MOST_WORDS + 1).string().trim()
            val isPlain = response.header("content-type")?.startsWith("text/plain") == true
            return if (isPlain && words.isNotEmpty() && words.length <= MOST_WORDS) LifeError.Failed(words, response.code) else status
        }

        const val PROTOCOL_VERSION = "2026-07-28"

        /** The card options this app carries out itself (the computer's `APP_ACTS`): one it leaves out is never on a card here. */
        internal val CARRIES_OUT = listOf(
            "open_encryption", "runsAdmin", "showsComputer", "signsIn", "unlocksHost", "verifiesOwner",
        )
        const val READ_TIMEOUT_SECONDS = 10L
        const val FILE_IDLE_SECONDS = 60L
        private const val MOST_WORDS = 400L
        const val ACTION_IDLE_TIMEOUT_MILLIS = 15_000L
        const val NOT_ENCRYPTED = "Passwords leave this phone only over Life’s encrypted link. Pair it again by scanning the code on your computer."
        /** His computer answered, but gave no new token. Never that nothing was sent: an earlier try may have gone. */
        const val NOT_SIGNED_IN = "Life could not sign this phone in just now."
        /** Room for the largest: a site's CAPTCHA, its picture in base64. */
        private const val MAX_PLAIN_BYTES = 2_097_152L
        private const val MARGIN_MILLIS = 60_000L
        /** How long past its wait a held poll may take before the computer counts as out of reach. */
        private const val POLL_MARGIN_MILLIS = 15_000L
        private val json = Json { ignoreUnknownKeys = true }

        fun envelope(tool: String, arguments: JsonObject, progressToken: String?, answerKey: String?, isFromChat: Boolean): String =
            buildJsonObject {
                put("jsonrpc", "2.0")
                put("id", 1)
                put("method", "tools/call")
                putJsonObject("params") {
                    put("name", tool)
                    put("arguments", arguments)
                    putJsonObject("_meta") {
                        client()
                        progressToken?.let { put("progressToken", it) }
                        answerKey?.let { put("life/answerKey", it) }
                        if (isFromChat) put("life/fromChat", true)
                    }
                }
            }.toString()

        private fun pollEnvelope(name: String, cursor: String?, waitMillis: Long): String = buildJsonObject {
            put("jsonrpc", "2.0")
            put("id", 1)
            put("method", "events/poll")
            putJsonObject("params") {
                put("name", name)
                putJsonObject("arguments") {}
                cursor?.let { put("cursor", it) }
                if (waitMillis > 0) put("wait", waitMillis)
                putJsonObject("_meta") { client() }
            }
        }.toString()

        private fun JsonObjectBuilder.client() {
            putJsonObject("io.modelcontextprotocol/clientCapabilities") {}
            putJsonObject("io.modelcontextprotocol/clientInfo") {
                put("name", "Life for Android")
                put("version", "1")
            }
            put("io.modelcontextprotocol/protocolVersion", PROTOCOL_VERSION)
            putJsonArray("life/carriesOut") { CARRIES_OUT.forEach { add(it) } }
        }

        /** One JSON-RPC message: a progress of ours goes to `onProgress`; the result gives the tool's text, or a
         * poll's answer whole. Null: neither. */
        fun message(text: String, progressToken: String?, onProgress: ((String) -> Unit)?): String? = failingAsLifeError {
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
            if ("events" in result) return result.toString()
            val content = result["content"]?.jsonArray?.firstOrNull() as? JsonObject
            val text = content?.get("text")?.jsonPrimitive?.contentOrNull ?: return null
            if (result["isError"]?.jsonPrimitive?.booleanOrNull == true) {
                // The refusal's kind is read here, never from its words.
                val kind = ((result["_meta"] as? JsonObject)?.get("life/refusal") as? JsonPrimitive)?.contentOrNull
                val isAlreadyRemoved = kind == "already_removed"
                throw LifeError.Refused(
                    why = if (isAlreadyRemoved) LifeError.ALREADY_REMOVED else text,
                    isInvalid = kind == "invalid_arguments",
                    isAlreadyRemoved = isAlreadyRemoved,
                )
            }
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
