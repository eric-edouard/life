package com.ericedouard.life.voice

import com.ericedouard.life.maclink.Pairing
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

    /** False only where the computer explicitly reports it can't learn from a recording. */
    val canRecord: Boolean get() = takesRecordings != false

    /** How many samples the computer holds; null when it can't say. */
    val samples: Int?
        get() = when (state) {
            State.Ready -> exemplars?.coerceAtLeast(0)
            State.Needed, State.Retry -> (exemplars ?: 0).coerceAtLeast(0)
            State.Unavailable, State.Busy, State.Unknown -> null
        }

    /** Why voice setup is unavailable here, and what to do instead (row C69). */
    val unavailableLine: String
        get() = if (canRecord) {
            "Voice setup needs local speech recognition running on your computer."
        } else {
            "This computer can’t learn from a recording here. Teach it in Life’s setup on your computer."
        }

    /** Why the computer can't report or teach voice now; null when it can. */
    val unknownLine: String?
        get() = when (state) {
            State.Ready, State.Needed, State.Retry -> null
            State.Unavailable -> unavailableLine
            State.Busy -> "Your computer is busy. Try again in a moment."
            // His computer answered a state this app doesn't know: this app is the older side.
            State.Unknown -> "Update Life on this phone to set up your voice."
        }
}

/** Local "Hey Life" wake-word seed clips on this computer (`GET`/`POST /owner-voice/wake-seeds`, row C65). */
@Serializable data class WakeSeeds(
    val count: Int = 0,
    val state: State = State.Unknown,
    val target: Int = 3,
) {
    @Serializable enum class State {
        @SerialName("ready") Ready,
        @SerialName("needed") Needed,
        @SerialName("unavailable") Unavailable,
        @SerialName("retry") Retry,
        Unknown,
    }

    val isComplete: Boolean get() = state == State.Ready || (target > 0 && count >= target)
}

private const val ENOUGH = 3

/** One turn of a recording. */
@Serializable data class VoiceTurn(val jobId: String, val turnIndex: Int)

/** A clip where one person speaks, for him to say whether it is him. */
@Serializable data class VoiceClip(
    val jobId: String,
    val turnIndex: Int,
    val start: Double,
    val end: Double,
    val day: String? = null,
    val words: List<Word> = emptyList(),
) {
    @Serializable data class Word(val text: String, val start: Double? = null, val end: Double? = null)

    val id get() = "${jobId.lowercase()}#$turnIndex"
    val said: String get() = words.map { it.text.trim() }.filter { it.isNotEmpty() }.joinToString(" ")
    val isPlayableWithWords: Boolean get() = end > start && said.isNotEmpty() && turnIndex >= 0 && RecordingRef.normalizeUuid(jobId) != null
}

/** Exact-mode response for `POST /owner-voice/candidates` with `{ turns, exact: true }` (max 50 turns). */
@Serializable
data class OwnerVoiceExactCandidates(
    val candidates: List<VoiceClip> = emptyList(),
    val unavailable: List<VoiceTurn> = emptyList(),
) {
    val isEmpty: Boolean get() = candidates.isEmpty() && unavailable.isEmpty()

    companion object {
        const val MAX_BATCH_SIZE = 50

        fun decode(text: String): OwnerVoiceExactCandidates {
            val raw = LifeAPI.json.decodeFromString<OwnerVoiceExactCandidates>(text)
            return OwnerVoiceExactCandidates(
                candidates = raw.candidates.filter { it.isPlayableWithWords },
                unavailable = raw.unavailable,
            )
        }
    }
}

/** The voice server's routes about his voice, over the pairing's own way to the computer. */
class OwnerVoiceAPI(private val pairing: Pairing, http: OkHttpClient) {
    // Its computer may listen to the clip again before it answers.
    private val http = http.newBuilder().callTimeout(30, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()

    suspend fun status(): OwnerVoiceStatus = try {
        ask(url())
    } catch (e: LifeError.Failed) {
        // No such route there: a computer from before voice setup. A 403 alone says nothing of its version.
        if (e.status == 404) throw LifeError.Failed("Update Life on your computer to set up your voice.", 404, needsUpdate = true)
        throw e
    }

    /** Saves an Ogg Opus voice sample (8 to 20 s, at most 1 MiB) via `POST /owner-voice`. */
    suspend fun teach(ogg: ByteArray): OwnerVoiceStatus {
        requireValidSample(ogg)
        return decode(send(url(), ogg.toRequestBody(OGG_MEDIA_TYPE)))
    }

    /** Reads local "Hey Life" wake-word seed progress via `GET /owner-voice/wake-seeds`. */
    suspend fun readWakeSeeds(): WakeSeeds = ask(url("wake-seeds"))

    /** Saves a consented Ogg Opus "Hey Life" wake seed (3 to 20 s, at most 1 MiB) with `X-Wake-Seed-Consent: local-retain`. */
    suspend fun saveWakeSeed(ogg: ByteArray): WakeSeeds {
        requireValidSample(ogg)
        val headers = mapOf(WAKE_SEED_CONSENT_HEADER to WAKE_SEED_CONSENT_VALUE)
        return decode(send(url("wake-seeds"), ogg.toRequestBody(OGG_MEDIA_TYPE), headers))
    }

    /** The clips worth asking him about, among `turns` and the ones his computer wasn't sure of. One without words is
     * never shown. */
    suspend fun candidates(turns: List<VoiceTurn>): List<VoiceClip> {
        val body = buildJsonObject { put("turns", LifeAPI.json.encodeToJsonElement(turns.take(MAX_TURNS))) }
        return ask<Candidates>(url("candidates"), body).candidates.filter { it.end > it.start && it.said.isNotEmpty() }
    }

    /** Evaluates up to 50 explicit turns via `POST /owner-voice/candidates` with `exact: true` (row C68). */
    suspend fun exactCandidates(turns: List<VoiceTurn>): OwnerVoiceExactCandidates {
        val slice = turns.take(OwnerVoiceExactCandidates.MAX_BATCH_SIZE)
        val body = buildJsonObject {
            put("turns", LifeAPI.json.encodeToJsonElement(slice))
            put("exact", true)
        }
        val text = sendJson(url("candidates"), body)
        return try {
            OwnerVoiceExactCandidates.decode(text)
        } catch (_: IllegalArgumentException) {
            throw LifeError.Failed(UNREADABLE)
        }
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

    private fun url(route: String? = null): HttpUrl =
        pairing.server.toHttpUrl().newBuilder().addPathSegment("owner-voice").apply { route?.let(::addPathSegment) }.build()

    private suspend inline fun <reified T> ask(url: HttpUrl, body: JsonObject? = null): T =
        decode(sendJson(url, body))

    private inline fun <reified T> decode(text: String): T = try {
        LifeAPI.json.decodeFromString<T>(text)
    } catch (_: IllegalArgumentException) {
        throw LifeError.Failed(UNREADABLE)
    }

    private suspend fun sendJson(url: HttpUrl, body: JsonObject?): String =
        send(url, body?.toString()?.toRequestBody(JSON_MEDIA_TYPE))

    private suspend fun send(
        url: HttpUrl,
        body: RequestBody? = null,
        headers: Map<String, String> = emptyMap(),
    ): String = withContext(Dispatchers.IO) {
        val request = Request.Builder().url(url)
            .apply {
                headers.forEach { (name, value) -> header(name, value) }
                body?.let { post(it) }
            }.build()
        try {
            runInterruptible {
                http.newCall(request).execute().use {
                    if (it.code == 401) throw LifeError.UnknownPhone
                    if (!it.isSuccessful) throw LifeError.Failed("Your computer answered ${it.code}.", status = it.code)
                    it.body.string()
                }
            }
        } catch (e: IOException) {
            // He left the page: no failure to report.
            currentCoroutineContext().ensureActive()
            throw LifeError.of(e)
        }
    }

    private fun requireValidSample(ogg: ByteArray) {
        if (ogg.isEmpty()) throw LifeError.Failed(EMPTY_SAMPLE)
        if (ogg.size > MOST_BYTES) throw LifeError.Failed(TOO_LARGE)
    }

    companion object {
        const val MOST_BYTES = 1_048_576
        const val WAKE_SEED_CONSENT_HEADER = "X-Wake-Seed-Consent"
        const val WAKE_SEED_CONSENT_VALUE = "local-retain"
        private const val MAX_TURNS = 500
        private const val UNREADABLE = "This phone can’t read your computer’s answer."
        private const val EMPTY_SAMPLE = "Nothing was recorded."
        private const val TOO_LARGE = "That recording is too large to send."
        private val JSON_MEDIA_TYPE = "application/json".toMediaType()
        private val OGG_MEDIA_TYPE = "audio/ogg".toMediaType()
    }
}

@Serializable private data class Candidates(val candidates: List<VoiceClip> = emptyList())
@Serializable private data class Sound(val wav: String)
@Serializable private data class Confirmed(val state: String)
