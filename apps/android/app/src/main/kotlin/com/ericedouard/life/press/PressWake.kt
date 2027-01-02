package com.ericedouard.life.press

import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.spokenask.SpokenAskState
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** A button that closed a wake still needs a marked recording if the phone died before verification. */
internal suspend fun AcceptedPress.markWake(pairing: Pairing, http: OkHttpClient) = runInterruptible {
    val start = requireNotNull(wakeStart)
    val url = pairing.server.toHttpUrl().newBuilder().addPathSegment("sources").addPathSegment(press.source)
        .addPathSegment("wakes").build()
    val client = http.newBuilder().callTimeout(5, TimeUnit.SECONDS).build()
    fun post(path: String?, body: String): Boolean {
        val target = if (path == null) url else url.newBuilder().addPathSegment(path).build()
        val request = Request.Builder().url(target).post(body.toRequestBody("application/json".toMediaType())).build()
        return client.newCall(request).execute().use {
            check(it.isSuccessful)
            requireNotNull(Json.parseToJsonElement(it.body.string()).jsonObject["accepted"]?.jsonPrimitive?.booleanOrNull)
        }
    }
    val marked = post(null, buildJsonObject {
        put("ask", SpokenAskState.idOf(start))
        put("start", Instant.ofEpochMilli(start).toString())
        put("end", Instant.ofEpochMilli(requireNotNull(wakeEnd)).toString())
        put("hasActivity", true)
    }.toString())
    if (!marked) return@runInterruptible false
    post("speech-end", buildJsonObject {
        put("start", Instant.ofEpochMilli(start).toString())
        put("speechEnd", Instant.ofEpochMilli(press.at).toString())
        put("closed", true)
    }.toString())
    true
}
