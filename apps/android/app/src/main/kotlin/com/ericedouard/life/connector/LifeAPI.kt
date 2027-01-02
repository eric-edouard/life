package com.ericedouard.life.connector

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.Request
import okhttp3.Response

/**
 * Life's connector transport, as on the iPhone (`LifeConnector/LifeAPI.swift`).
 * Each feature's calls and the shapes it reads live in its own `<feature>/<Feature>API.kt` as extensions of this class,
 * so `connector/` stays free of feature imports. The wire's shapes are read only as far as the screens draw them;
 * anything else in Life's answer is skipped, and an item of a kind this phone does not draw is left out, never an error.
 */
class LifeAPI(private val client: MCPClient, val pairingId: String, internal val onMemoryDeleted: () -> Unit = {}) {
    /** One tool call under this pairing (`MCPClient.call`). */
    internal suspend fun call(
        tool: String,
        arguments: JsonObject = JsonObject(emptyMap()),
        answerKey: String? = null,
        isChange: Boolean = answerKey != null,
        silenceSeconds: Long? = null,
        isSecret: Boolean = false,
        isFromChat: Boolean = false,
        onProgress: ((String) -> Unit)? = null,
    ): String = client.call(pairingId, tool, arguments, answerKey, isChange, silenceSeconds, isSecret, isFromChat, onProgress)

    /** One plain request (`MCPClient.exchange`). */
    internal suspend fun exchange(
        path: String,
        body: String? = null,
        seconds: Long = MCPClient.READ_TIMEOUT_SECONDS,
        isSecret: Boolean = false,
        refusal: String = MCPClient.NOT_ENCRYPTED,
        endsWithCaller: Boolean = false,
    ) = client.exchange(pairingId, path, body, seconds, isSecret, refusal, endsWithCaller)

    /** One long-lived or binary Mac-link-only stream (`MCPClient.watch`). */
    internal suspend fun <T> watch(
        path: String,
        idleSeconds: Long,
        refusal: String,
        retryOnDrop: Boolean = true,
        read: (Response) -> T,
    ): T = client.watch(pairingId, path, idleSeconds, refusal, retryOnDrop, read)

    /** One long-lived stream over any owner pairing (`MCPClient.stream`). */
    internal suspend fun <T> stream(path: String, idleSeconds: Long, read: (Response) -> T): T =
        client.stream(pairingId, path, idleSeconds, refusal = null, read = read)

    /** What happened of `event` past `cursor`, held up to `waitMillis` (`MCPClient.poll`). */
    internal suspend fun poll(event: String, cursor: String?, waitMillis: Long): String = client.poll(pairingId, event, cursor, waitMillis)

    /** One request outside the tools (`MCPClient.exchange`). */
    internal suspend fun <T> exchange(
        path: String,
        ask: Request.Builder.() -> Request.Builder,
        cancelCallOnCancel: Boolean = false,
        read: (Response) -> T,
    ): T = client.exchange(pairingId, path, ask, cancelCallOnCancel, read)

    companion object {
        /** A null where a default stands reads as the default: one never drops a whole card. */
        val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }
    }
}

/** The text of a route his phone alone may call. `isSecret`: over the Mac link alone. `endsWithCaller`: it only reads, and
 * is cut with its caller. */
internal suspend fun LifeAPI.phoneOnly(
    path: String, body: JsonObject?, seconds: Long, isSecret: Boolean = false, endsWithCaller: Boolean = false,
): String {
    val reply = exchange(path, body?.toString(), seconds, isSecret, endsWithCaller = endsWithCaller)
    return when (reply.code) {
        200 -> reply.text
        401 -> throw LifeError.Failed(MCPClient.NOT_SIGNED_IN, reply.code, hasGone = false)
        403 -> throw LifeError.Failed("Your computer allows this from a phone paired by scanning its code. Pair this one again that way.", reply.code)
        400, 409, 413 -> throw LifeError.Failed(reply.text.ifBlank { "Life refused it." }, reply.code)
        else -> throw LifeError.Failed("Life answered ${reply.code}.", reply.code)
    }
}

internal inline fun <reified T> readable(text: String): T =
    runCatching { LifeAPI.json.decodeFromString<T>(text) }.getOrNull() ?: throw LifeError.Failed("Life's answer is not readable.")
