package com.ericedouard.life.wake

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeError
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request

/** Result of `GET /wake-model` on the voice server (mirrors `ServerClient.WakeModelDownload` on iOS). */
sealed interface WakeModelDownload {
    data object NotFound : WakeModelDownload
    data object NotModified : WakeModelDownload
    data class Downloaded(
        val bytes: ByteArray,
        val sha256: String,
        val threshold: Float,
        val name: String,
    ) : WakeModelDownload {
        override fun equals(other: Any?): Boolean =
            this === other || (other is Downloaded &&
                bytes.contentEquals(other.bytes) &&
                sha256 == other.sha256 &&
                threshold == other.threshold &&
                name == other.name)

        override fun hashCode(): Int =
            ((bytes.contentHashCode() * 31 + sha256.hashCode()) * 31 + threshold.hashCode()) * 31 + name.hashCode()
    }
}

/** Shared constants matching iOS `HeyLifeDetector` and `apps/voice-server/src/wake/wake-model-files.ts`. */
object WakeModelConstants {
    const val DEFAULT_THRESHOLD = 0.94f
    const val MIN_THRESHOLD = 0.5f
    const val MAX_THRESHOLD = 0.99f
    const val SAMPLE_RATE = 16_000
    /** One 80 ms streaming step at 16 kHz mono PCM. */
    const val CHUNK_SAMPLES = 1_280

    fun validThreshold(value: Float?): Float? =
        value?.takeIf { it.isFinite() && it in MIN_THRESHOLD..MAX_THRESHOLD }

    fun shaPrefix(etag: String): String =
        stripEtagQuotes(etag).substringBefore(':').lowercase()

    fun stripEtagQuotes(etag: String): String =
        etag.trim().removePrefix("W/").trim('"')

    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}

/** Downloads the owner's local wake-word ONNX model from the voice server (`GET /wake-model`). */
class WakeModelAPI(private val pairing: Pairing, http: OkHttpClient) {
    private val http = http.newBuilder()
        .callTimeout(30, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    suspend fun download(ifNoneMatch: String? = null): WakeModelDownload = withContext(Dispatchers.IO) {
        val url = pairing.server.toHttpUrl().newBuilder().addPathSegment("wake-model").build()
        val request = Request.Builder().url(url)
            .header("authorization", "Bearer ${pairing.token}")
            .apply {
                val tag = ifNoneMatch?.let(WakeModelConstants::stripEtagQuotes)?.takeIf { it.isNotEmpty() }
                if (tag != null) header("If-None-Match", "\"$tag\"")
            }
            .build()
        try {
            runInterruptible {
                http.newCall(request).execute().use { response ->
                    when (response.code) {
                        404 -> WakeModelDownload.NotFound
                        304 -> WakeModelDownload.NotModified
                        401 -> throw LifeError.UnknownPhone
                        200 -> {
                            val bytes = response.body.bytes()
                            val etag = WakeModelConstants.stripEtagQuotes(response.header("ETag").orEmpty())
                            val threshold = WakeModelConstants.validThreshold(
                                response.header("X-Wake-Threshold")?.toFloatOrNull(),
                            ) ?: WakeModelConstants.DEFAULT_THRESHOLD
                            val name = response.header("X-Wake-Model-Name")?.takeIf { it.isNotBlank() }
                                ?: "wake-model.onnx"
                            WakeModelDownload.Downloaded(bytes, etag, threshold, name)
                        }
                        else -> throw LifeError.Failed("Your computer answered ${response.code}.", status = response.code)
                    }
                }
            }
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw LifeError.of(e)
        }
    }
}
