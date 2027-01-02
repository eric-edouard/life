package com.ericedouard.life.voice

import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.voiceCall
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** Writes a padded quiet range to the paired voice server so out-loud playback is kept out of transcription. */
fun interface QuietRangeWriter {
    suspend fun write(id: String, span: QuietSpan, pairingId: String, source: String): Boolean
}

/**
 * Handwritten client for `POST /quiet-ranges` on the voice server (matches `OwnerVoiceAPI.kt`).
 * Idempotent by `id`: retrying a piece returns the range as stored.
 */
class QuietRangesAPI(private val pairing: Pairing, http: OkHttpClient) {
    private val http = http.newBuilder().callTimeout(10, TimeUnit.SECONDS).readTimeout(10, TimeUnit.SECONDS).build()

    /** Sends one quiet range piece; returns true when accepted (2xx), throws `LifeError` on auth/network/server failure. */
    suspend fun put(id: String, span: QuietSpan, source: String = "playback"): Boolean {
        if (span.endMs <= span.startMs) return false
        val url = pairing.server.toHttpUrl().newBuilder().addPathSegment("quiet-ranges").build()
        val payload = Json.encodeToString(
            QuietRangeBody(
                id = id,
                startedAt = Instant.ofEpochMilli(span.startMs).toString(),
                endedAt = Instant.ofEpochMilli(span.endMs).toString(),
                source = source,
            ),
        )
        val request = Request.Builder()
            .url(url)
            .post(payload.toRequestBody("application/json".toMediaType()))
            .build()
        return http.voiceCall(request) { true }
    }

    @Serializable
    private data class QuietRangeBody(
        val id: String,
        val startedAt: String,
        val endedAt: String,
        val source: String,
    )
}
