package com.ericedouard.life.dictation

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeAPI
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody

/** The voice server's routes for what he dictates, on the computer of `pairing` and no other, over the pairing's own way to it. */
class DictationAPI(private val pairing: Pairing, http: OkHttpClient) {
    enum class Route(val path: String) {
        /** Heard as the computer's own Speech to text says: for a recording the phone could not hear, and for every field but Ask Life's. */
        Field("dictation/transcript"),
        /** Ask Life, on the computer. */
        Composer("dictation/composer"),
        /** Ask Life, through the computer to the cloud. */
        Cloud("dictation/composer/remote");

        companion object {
            /** Where a recording goes when his choice is `mode`, off the phone or once the phone could not hear it. */
            fun of(mode: DictationMode, isComposer: Boolean): Route = when {
                !isComposer || mode == DictationMode.Phone -> Field
                mode == DictationMode.Computer -> Composer
                else -> Cloud
            }
        }
    }

    // Ten minutes of his voice take their time; the field's own bound is shorter (`Dictation`).
    private val http = http.newBuilder().callTimeout(300, TimeUnit.SECONDS).readTimeout(300, TimeUnit.SECONDS).build()

    /** The words of `ogg` (`OggOpus`); throws `ComputerSpeechError`. `isLive`: he is still speaking; his computer hears it by itself,
     * whatever its Speech to text says. */
    suspend fun words(ogg: ByteArray, route: Route, isLive: Boolean = false): String {
        val (status, body) = post(route.path, ogg.toRequestBody("audio/ogg".toMediaType()), isLive)
        if (status == 200) return parse<Words>(body)?.text ?: throw ComputerSpeechError.NotReached()
        val said = parse<Refusal>(body)
        // A way to the computer that answers for it, silent as it is.
        if (said == null && status in SILENT) throw ComputerSpeechError.NotReached()
        throw ComputerSpeechError.Refused(status, said?.error, said?.message.orEmpty().trimEnd('.'))
    }

    /** Whether nothing more is to be sent of `range`: kept by the computer, or refused for good. */
    suspend fun leaveOut(range: QuietRange): Boolean {
        val body = LifeAPI.json.encodeToString(QuietRangeInput(range.id, "dictation", range.startedAt, range.endedAt))
        val status = try {
            post("quiet-ranges", body.toRequestBody("application/json".toMediaType())).first
        } catch (_: ComputerSpeechError) {
            return false
        }
        // 401: this phone is to be paired again. 408 and 429 pass.
        return status in 200..299 || (status in 400..499 && status !in setOf(401, 408, 429))
    }

    private suspend fun post(path: String, body: RequestBody, isLive: Boolean = false): Pair<Int, String> = withContext(Dispatchers.IO) {
        val url = pairing.server.toHttpUrl().newBuilder().addPathSegments(path).build()
        val request = Request.Builder().url(url).header("authorization", "Bearer ${pairing.token}").post(body)
            .apply { if (isLive) header("X-Preview", "1") }.build()
        try {
            runInterruptible { http.newCall(request).execute().use { it.code to it.body.string() } }
        } catch (_: IOException) {
            currentCoroutineContext().ensureActive()
            throw ComputerSpeechError.NotReached()
        }
    }

    private inline fun <reified T> parse(body: String): T? = try {
        LifeAPI.json.decodeFromString<T>(body)
    } catch (_: IllegalArgumentException) {
        null
    }

    private companion object {
        val SILENT = setOf(502, 503, 504, 530)
    }
}

@Serializable private data class Words(val text: String)
@Serializable private data class Refusal(val error: String, val message: String)
@Serializable private data class QuietRangeInput(val id: String, val source: String, val startedAt: String, val endedAt: String)
