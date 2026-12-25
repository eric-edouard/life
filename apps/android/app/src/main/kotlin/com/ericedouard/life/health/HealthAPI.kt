package com.ericedouard.life.health

import com.ericedouard.life.Pairing
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * Thin HTTP uploader for `POST /apple-health` on the paired voice server.
 * Note: the server route is still named `/apple-health` until a coordinated server rename migrates source ids.
 *
 * Privacy: sends read-only sleep stage spans and workout summaries only to the owner's paired computer; turned off
 * in Settings > Phone > Permissions or Health Connect settings.
 */
class HealthAPI(
    private val pairing: Pairing,
    private val client: OkHttpClient,
) {
    /** Uploads one bounded chunk (max 1000 valid measurements). Throws [IOException] on non-2xx responses. */
    suspend fun upload(measurements: List<HealthMeasurement>) = runInterruptible(Dispatchers.IO) {
        require(measurements.size <= HealthMeasurement.MAX_CHUNK_SIZE) { "Chunk exceeds 1000 measurements" }
        val body = Json.encodeToString(HealthMeasurement.encodeBody(measurements))
        val url = pairing.server.toHttpUrl().newBuilder().addPathSegment("apple-health").build()
        val request = Request.Builder()
            .url(url)
            .header("authorization", "Bearer ${pairing.token}")
            .post(body.toRequestBody("application/json".toMediaType()))
            .build()
        client.newBuilder().callTimeout(CALL_TIMEOUT_SECONDS, TimeUnit.SECONDS).build()
            .newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    throw IOException("Health upload refused (HTTP ${response.code})")
                }
            }
    }

    private companion object {
        const val CALL_TIMEOUT_SECONDS = 30L
    }
}
