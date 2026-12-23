package com.ericedouard.life.voice

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import java.io.IOException
import java.util.Base64
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody

/** Whether his computer knows his voice (`GET /owner-voice`). */
@Serializable data class OwnerVoiceStatus(
    val state: State = State.Unknown,
    /** How many clips it learned his voice from. */
    val exemplars: Int? = null,
    /** False where it can't learn a voice from a recording. */
    val takesRecordings: Boolean? = null,
) {
    @Serializable enum class State {
        @SerialName("ready") Ready,
        @SerialName("needed") Needed,
        @SerialName("unavailable") Unavailable,
        @SerialName("retry") Retry,
        @SerialName("busy") Busy,
        Unknown,
    }

    /** Null when his computer can't say. A voice known from fewer than three clips isn't confirmed yet. */
    val isConfirmed: Boolean?
        get() = when (state) {
            State.Ready -> exemplars == null || exemplars >= ENOUGH
            State.Needed, State.Retry -> false
            State.Unavailable, State.Busy, State.Unknown -> null
        }

    /** Where his computer can learn from a sample he records here, and answers now. */
    val canRecord get() = isConfirmed != null && takesRecordings != false

    /** Why his computer can't say; null when it did. */
    val unknownLine: String?
        get() = when (state) {
            State.Ready, State.Needed, State.Retry -> null
            State.Unavailable ->
                if (takesRecordings == false) "This computer can’t learn from a recording here. Teach it in Life’s setup on your computer."
                else "Voice setup needs local speech recognition running on your computer."
            State.Busy -> "Your computer is busy. Try again in a moment."
            State.Unknown -> "Update Life on this phone and on your computer to set up your voice."
        }

    /** How far his voice is, under whether it is confirmed. */
    val standing: String?
        get() {
            val held = exemplars ?: if (state == State.Ready) return null else 0
            val samples = if (held == 1) "1 sample" else "$held samples"
            return when {
                isConfirmed == null -> unknownLine
                isConfirmed == true -> samples
                !canRecord -> "Teach Life more of your voice in Life’s setup on your computer."
                held == 0 -> "Read a few lines, and Life knows you."
                else -> "$samples. ${(ENOUGH - held).coerceAtLeast(1)} more and Life knows your voice."
            }
        }
}

private const val ENOUGH = 3

/** One turn of a recording. */
@Serializable data class VoiceTurn(val jobId: String, val turnIndex: Int)

/** A clip where one person speaks, for him to say whether it is him. */
@Serializable data class VoiceClip(
    val jobId: String, val turnIndex: Int, val start: Double, val end: Double, val words: List<Word> = emptyList(),
) {
    @Serializable data class Word(val text: String)

    val id get() = "$jobId#$turnIndex"
    val said: String get() = words.map { it.text.trim() }.filter { it.isNotEmpty() }.joinToString(" ")
}

/** The voice server's routes about his voice, over the pairing's own way to the computer. */
class OwnerVoiceAPI(private val pairing: Pairing, http: OkHttpClient) {
    // Its computer may listen to the clip again before it answers.
    private val http = http.newBuilder().callTimeout(30, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()

    suspend fun status(): OwnerVoiceStatus = ask(url())

    /** The clips worth asking him about, among `turns` and the ones his computer wasn't sure of. One without words is
     * never shown. */
    suspend fun candidates(turns: List<VoiceTurn>): List<VoiceClip> {
        val body = buildJsonObject { put("turns", LifeAPI.json.encodeToJsonElement(turns.take(MAX_TURNS))) }
        return ask<Candidates>(url("candidates"), body).candidates.filter { it.end > it.start && it.said.isNotEmpty() }
    }

    /** The clip's sound, as a WAV file. */
    suspend fun sound(clip: VoiceClip): ByteArray {
        val url = url("clip").newBuilder()
            .addQueryParameter("jobId", clip.jobId).addQueryParameter("turnIndex", clip.turnIndex.toString()).build()
        val wav = ask<Sound>(url).wav
        return try {
            Base64.getDecoder().decode(wav)
        } catch (_: IllegalArgumentException) {
            throw LifeError.Failed(UNREADABLE)
        }
    }

    /** His yes: this clip is his voice. False when his computer can't learn from it. */
    suspend fun confirm(clip: VoiceClip): Boolean {
        val body = buildJsonObject {
            put("jobId", clip.jobId)
            put("turnIndex", clip.turnIndex)
            put("start", clip.start)
            put("end", clip.end)
        }
        return ask<Confirmed>(url("confirm"), body).state == "added"
    }

    /** A sample he recorded, checked by him: his computer learns from it, then deletes it. The same one sent again adds nothing. */
    suspend fun teach(ogg: ByteArray): OwnerVoiceStatus {
        require(ogg.size in 1..MOST_BYTES) { "Not a sample his computer takes" }
        return read(send(url(), ogg.toRequestBody("audio/ogg".toMediaType())))
    }

    private fun url(route: String? = null): HttpUrl =
        pairing.server.toHttpUrl().newBuilder().addPathSegment("owner-voice").apply { route?.let(::addPathSegment) }.build()

    private suspend inline fun <reified T> ask(url: HttpUrl, body: JsonObject? = null): T =
        read(send(url, body?.toString()?.toRequestBody("application/json".toMediaType())))

    private inline fun <reified T> read(text: String): T = try {
        LifeAPI.json.decodeFromString<T>(text)
    } catch (_: IllegalArgumentException) {
        throw LifeError.Failed(UNREADABLE)
    }

    private suspend fun send(url: HttpUrl, body: RequestBody?): String = withContext(Dispatchers.IO) {
        val request = Request.Builder().url(url).header("authorization", "Bearer ${pairing.token}")
            .apply { body?.let(::post) }.build()
        try {
            runInterruptible {
                http.newCall(request).execute().use {
                    if (it.code == 401) throw LifeError.UnknownPhone
                    if (!it.isSuccessful) throw LifeError.Failed("Your computer answered ${it.code}.")
                    it.body.string()
                }
            }
        } catch (e: IOException) {
            // He left the page: no failure to report.
            currentCoroutineContext().ensureActive()
            throw LifeError.of(e)
        }
    }

    companion object {
        /** The most his computer takes for one sample. */
        const val MOST_BYTES = 1_048_576
        private const val MAX_TURNS = 500
        private const val UNREADABLE = "This phone can’t read your computer’s answer."
    }
}

@Serializable private data class Candidates(val candidates: List<VoiceClip> = emptyList())
@Serializable private data class Sound(val wav: String)
@Serializable private data class Confirmed(val state: String)
