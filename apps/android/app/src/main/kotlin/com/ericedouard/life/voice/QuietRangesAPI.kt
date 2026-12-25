package com.ericedouard.life.voice

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeError
import java.io.IOException
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** Writes a padded quiet range to the paired voice server so out-loud playback or dictation is kept out of transcription. */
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
    suspend fun put(id: String, span: QuietSpan, source: String = "playback"): Boolean = withContext(Dispatchers.IO) {
        if (span.endMs <= span.startMs) return@withContext false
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
            .header("authorization", "Bearer ${pairing.token}")
            .post(payload.toRequestBody("application/json".toMediaType()))
            .build()
        try {
            runInterruptible {
                http.newCall(request).execute().use { response ->
                    if (response.code == 401) throw LifeError.UnknownPhone
                    if (!response.isSuccessful) throw LifeError.Failed("Your computer answered ${response.code}.")
                    true
                }
            }
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw LifeError.of(e)
        }
    }

    /**
     * Outbox delivery for `POST /quiet-ranges`: returns `true` when the server accepted it (2xx) or refused it for good
     * (non-retryable 4xx), and `false` on retryable statuses (`401, 403, 408, 429, 5xx`) or network failures so the entry
     * stays persisted on disk until the next flush.
     */
    suspend fun putForOutbox(id: String, span: QuietSpan, source: String = "playback"): Boolean = withContext(Dispatchers.IO) {
        if (span.endMs <= span.startMs) return@withContext true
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
            .header("authorization", "Bearer ${pairing.token}")
            .post(payload.toRequestBody("application/json".toMediaType()))
            .build()
        try {
            runInterruptible {
                http.newCall(request).execute().use { response ->
                    val code = response.code
                    code in 200..299 || (code in 400..499 && code !in LATER)
                }
            }
        } catch (_: IOException) {
            currentCoroutineContext().ensureActive()
            false
        }
    }

    @Serializable
    private data class QuietRangeBody(
        val id: String,
        val startedAt: String,
        val endedAt: String,
        val source: String,
    )

    companion object {
        /** Retryable HTTP codes matching `Uploader.LATER`: keep the entry in the outbox. */
        private val LATER = setOf(401, 403, 408, 429)
    }
}
