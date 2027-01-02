package com.ericedouard.life

import com.ericedouard.life.maclink.Pairing

import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.OkHttpClient
import okhttp3.HttpUrl.Companion.toHttpUrl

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
