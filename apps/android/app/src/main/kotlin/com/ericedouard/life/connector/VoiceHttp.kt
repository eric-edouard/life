package com.ericedouard.life.connector

import com.ericedouard.life.maclink.Pairing
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

internal const val VOICE_UNREADABLE = "This phone can’t read your computer’s answer."

/**
 * Executes one voice-server HTTP call on IO, mapping `401` to [LifeError.UnknownPhone] and IO failures to
 * [LifeError.of] while preserving coroutine cancellation.
 */
internal suspend fun <T> OkHttpClient.voiceExchange(
    request: Request,
    onResponse: (Response) -> T,
): T = withContext(Dispatchers.IO) {
    try {
        runInterruptible {
            newCall(request).execute().use { response ->
                if (response.code == 401) throw LifeError.UnknownPhone
                onResponse(response)
            }
        }
    } catch (e: IOException) {
        currentCoroutineContext().ensureActive()
        throw LifeError.of(e)
    }
}

/** Rejects non-2xx voice-server responses with [LifeError.Failed], preserving HTTP `status` for gateway detection. */
internal fun Response.requireVoiceSuccess(): Response {
    if (!isSuccessful) throw LifeError.Failed("Your computer answered $code.", status = code)
    return this
}

/** Executes a voice-server request requiring 2xx, throwing [LifeError.Failed] (with `status`) otherwise. */
internal suspend fun <T> OkHttpClient.voiceCall(
    request: Request,
    read: (Response) -> T,
): T = voiceExchange(request) { response -> read(response.requireVoiceSuccess()) }

/** Executes a voice-server request requiring 2xx and reads its body text. */
internal suspend fun OkHttpClient.voiceText(request: Request): String =
    voiceCall(request) { it.body.string() }

/** Decodes a voice-server JSON payload with [LifeAPI.json], throwing [LifeError.Failed] when malformed. */
internal inline fun <reified T> decodeVoiceJson(
    text: String,
    unreadable: String = VOICE_UNREADABLE,
): T = try {
    LifeAPI.json.decodeFromString<T>(text)
} catch (_: IllegalArgumentException) {
    throw LifeError.Failed(unreadable)
}

/** Run before the Mac link interceptor, which terminates the chain. Bodies are immutable bytes or reopenable files. */
internal fun MCPClient.voiceHttp(target: Pairing, held: LifeCredentials?, transport: OkHttpClient): OkHttpClient {
    val pairingId = held?.takeIf {
        it.endpoint.origin.trimEnd('/') + "/voice" == target.server.trimEnd('/') && it.endpoint.macLink == target.macLink
    }?.pairingId
    val builder = transport.newBuilder().followRedirects(false)
    builder.interceptors().add(0, okhttp3.Interceptor { chain ->
        val request = chain.request()
        val base = target.server.toHttpUrl()
        val url = request.url
        if (pairingId == null || url.scheme != base.scheme || url.host != base.host || url.port != base.port ||
            !url.encodedPath.startsWith(base.encodedPath.trimEnd('/') + "/")) throw IOException("Voice pairing unavailable")
        fun access(rejected: String?) = try {
            runBlocking { bearer(pairingId, rejected) }
        } catch (e: LifeError) {
            throw IOException("Voice authorization unavailable", e)
        }
        fun send(token: String) = chain.proceed(request.newBuilder().header("Authorization", "Bearer $token").build())
        val token = access(null)
        val reply = send(token)
        if (reply.code != 401 || request.body?.isOneShot() == true) reply else {
            reply.close()
            send(access(token))
        }
    })
    return builder.build()
}

/** Called before the pairing is made available, while nothing can consume either queue. */
internal fun rekeyVoiceQueues(files: List<File>, old: String, next: String) {
    for (file in files) {
        if (!file.exists()) continue
        val entries = try {
            Json.parseToJsonElement(file.readText()).jsonArray.map { it.jsonObject }
        } catch (e: IllegalArgumentException) {
            throw IOException("Voice queue unreadable", e)
        }
        val updated = entries.map {
            if (it["pairingId"] == JsonPrimitive(old)) JsonObject(it + ("pairingId" to JsonPrimitive(next))) else it
        }
        if (entries == updated) continue
        val tmp = File(file.parentFile, file.name + ".rekey")
        FileOutputStream(tmp).use {
            it.write(JsonArray(updated).toString().toByteArray())
            it.fd.sync()
        }
        Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    }
}
