package com.ericedouard.life.heylife

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeAPI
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
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.putJsonArray
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** Voice verification policy (`voice.heyLifeCheck`): defaults to `WAKE` per `#5496`. */
enum class HeyLifeCheckMode(val wire: String) {
    WAKE("wake"),
    EVERYTHING("everything");

    companion object {
        fun of(raw: String?): HeyLifeCheckMode =
            if (raw?.trim()?.lowercase() == EVERYTHING.wire) EVERYTHING else WAKE
    }
}

/** Live preview response from `POST /dictation/hey-life`. */
@Serializable
data class HeyLifeWords(
    val text: String = "",
    val words: List<Word>? = null,
) {
    @Serializable
    data class Word(val text: String, val start: Double, val end: Double)
}

/** Verified spoken-ask response from `POST /dictation/hey-life/verified`. */
@Serializable
data class HeyLifeVerified(
    val text: String? = null,
    val why: String? = null,
    val isPartlyUnconfirmed: Boolean? = null,
)

/** Per-ask stop state for accepted Hey Life turns (`#5380`). */
sealed interface HeyLifeStopState {
    data object Stopping : HeyLifeStopState
    data class Failed(val why: String) : HeyLifeStopState
}

/** Structured HTTP error from `/dictation/hey-life*` preserving the server's `error` code (`held`, `transcription_off`, `identity_busy`). */
class HeyLifeServerError(val status: Int, val code: String?, message: String) : Exception(message)

/** Voice-server spoken-ask transport matching `ServerClient+Dictation.swift` (routes under `/dictation/hey-life`). */
class HeyLifeAPI(private val pairing: Pairing, http: OkHttpClient) {
    private val previewHttp = http.newBuilder().callTimeout(30, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()
    private val verifyHttp = http.newBuilder().callTimeout(12, TimeUnit.SECONDS).readTimeout(12, TimeUnit.SECONDS).retryOnConnectionFailure(false).build()

    /** Previews the pendant's Ogg Opus audio between `from` and `to` (`POST /dictation/hey-life`). */
    suspend fun words(
        ogg: ByteArray,
        from: Instant,
        to: Instant,
        isContinuation: Boolean = false,
    ): HeyLifeWords = decode(sendOgg(previewHttp, ogg, from, to, verified = false, isContinuation = isContinuation))

    /** Verifies owner voice and words (`POST /dictation/hey-life/verified?partlyUnconfirmed=1`, single 12 s attempt). */
    suspend fun verifiedWords(
        ogg: ByteArray,
        from: Instant,
        to: Instant,
        isContinuation: Boolean = false,
    ): HeyLifeVerified = decode(sendOgg(verifyHttp, ogg, from, to, verified = true, isContinuation = isContinuation))

    private suspend fun sendOgg(
        client: OkHttpClient,
        ogg: ByteArray,
        from: Instant,
        to: Instant,
        verified: Boolean,
        isContinuation: Boolean,
    ): String = withContext(Dispatchers.IO) {
        if (ogg.isEmpty()) throw LifeError.Failed(EMPTY_AUDIO)
        if (ogg.size > MOST_BYTES) throw LifeError.Failed(TOO_LARGE)
        val url: HttpUrl = pairing.server.toHttpUrl().newBuilder()
            .addPathSegment("dictation")
            .addPathSegment("hey-life")
            .apply { if (verified) addPathSegment("verified") }
            .addQueryParameter("from", from.toString())
            .addQueryParameter("to", to.toString())
            .apply {
                if (verified) addQueryParameter("partlyUnconfirmed", "1")
                if (isContinuation) addQueryParameter("continuation", "1")
            }
            .build()
        val request = Request.Builder()
            .url(url)
            .header("authorization", "Bearer ${pairing.token}")
            .post(ogg.toRequestBody(OGG_MEDIA_TYPE))
            .build()
        try {
            runInterruptible {
                client.newCall(request).execute().use { response ->
                    val text = response.body.string()
                    if (response.code == 401) throw LifeError.UnknownPhone
                    if (!response.isSuccessful) {
                        val err = runCatching { LifeAPI.json.decodeFromString<ServerApiError>(text) }.getOrNull()
                        throw HeyLifeServerError(
                            status = response.code,
                            code = err?.error,
                            message = err?.message?.takeIf { it.isNotBlank() } ?: "Your computer answered ${response.code}.",
                        )
                    }
                    text
                }
            }
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw LifeError.of(e)
        }
    }

    private inline fun <reified T> decode(text: String): T = try {
        LifeAPI.json.decodeFromString<T>(text)
    } catch (_: IllegalArgumentException) {
        throw LifeError.Failed(UNREADABLE)
    }

    @Serializable private data class ServerApiError(val error: String? = null, val message: String? = null)

    companion object {
        /** Asks the paired computer where the request ends and whether it is a genuine request (`read_hey_life_request_end`). */
        suspend fun readRequestEnd(api: LifeAPI, lines: List<String>): HeyLifeRequestEndReading? {
            if (lines.isEmpty()) return null
            return runCatching {
                val args = buildJsonObject { putJsonArray("lines") { lines.forEach(::add) } }
                val raw = api.call("read_hey_life_request_end", args, silenceSeconds = 5)
                val obj = LifeAPI.json.decodeFromString<JsonObject>(raw)
                val intent = (obj["intent"] as? JsonPrimitive)?.contentOrNull
                val last = (obj["last"] as? JsonPrimitive)?.intOrNull
                when (intent) {
                    "cancelled" -> HeyLifeRequestEndReading.Cancelled
                    "no_request" -> HeyLifeRequestEndReading.NoRequest
                    "request", null -> last?.let { HeyLifeRequestEndReading.Request(it) }
                    else -> null
                }
            }.getOrNull()
        }

        const val MOST_BYTES = 1_048_576
        const val VERIFY_TIMEOUT_MS = 12_000L
        const val SERVER_STOPPED_MESSAGE = "You stopped this."
        private const val UNREADABLE = "This phone can’t read your computer’s answer."
        private const val EMPTY_AUDIO = "Nothing was heard."
        private const val TOO_LARGE = "That recording is too large to send."
        private val OGG_MEDIA_TYPE = "audio/ogg".toMediaType()
    }
}
