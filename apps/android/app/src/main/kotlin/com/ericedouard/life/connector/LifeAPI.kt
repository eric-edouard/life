package com.ericedouard.life.connector

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.Response

/**
 * Life's connector, typed: the only package tool names appear in, as on the iPhone (`LifeConnector/LifeAPI.swift`).
 * Each feature's calls and the shapes it reads are a file here (`ThreadAPI`, `CardsAPI`, `SettingsAPI`), written as
 * extensions of this class. The wire's shapes are read only as far as the screens draw them; anything else in Life's
 * answer is skipped, and an item of a kind this phone does not draw is left out, never an error.
 */
class LifeAPI(private val client: MCPClient, val pairingId: String) {
    /** One tool call under this pairing (`MCPClient.call`). */
    internal suspend fun call(
        tool: String,
        arguments: JsonObject = JsonObject(emptyMap()),
        answerKey: String? = null,
        isChange: Boolean = answerKey != null,
        onProgress: ((String) -> Unit)? = null,
    ): String = client.call(pairingId, tool, arguments, answerKey, isChange, onProgress)

    /** One plain request (`MCPClient.exchange`). */
    internal suspend fun exchange(path: String, body: String? = null, seconds: Long = MCPClient.READ_TIMEOUT_SECONDS, isSecret: Boolean = false) =
        client.exchange(pairingId, path, body, seconds, isSecret)

    /** A long answer, read as it comes (`MCPClient.watch`). */
    internal suspend fun watch(path: String, idleSeconds: Long, refusal: String, read: (Response) -> Unit) =
        client.watch(pairingId, path, idleSeconds, refusal, read)

    companion object {
        /** A null where a default stands reads as the default: one never drops a whole card. */
        val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }
    }
}
