package com.ericedouard.life.voice

import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import java.io.IOException
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.Locale
import java.util.concurrent.TimeUnit
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.CacheControl
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** One conversation waiting in the voice server's holding store (`GET /new-voices`). */
data class NewVoice(
    val id: String,
    val startedAt: Instant,
    val endedAt: Instant,
    val deletedAt: Instant,
    val isUnheard: Boolean,
)

/**
 * In-memory clip and transcript of one waiting voice (`GET /new-voices/{id}/clip`).
 * Never persisted to disk, cache, logs, search, or agent context.
 */
class NewVoiceClip(
    val audio: ByteArray,
    val words: String?,
) {
    /** Never prints clip audio or words into logs or crash diagnostics. */
    override fun toString(): String = "NewVoiceClip(bytes=${audio.size}, hasWords=${words != null})"
}

/** Voice-server routes for conversations waiting to be kept or deleted (`apps/voice-server/src/routes/new-voices.ts`). */
class NewVoicesAPI(private val pairing: Pairing, http: OkHttpClient) {
    // Explicit no-cache client: clips and words stay in memory only, never HTTP cache or disk.
    private val http = http.newBuilder()
        .cache(null)
        .callTimeout(30, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    sealed interface ClipResult {
        data class Loaded(val clip: NewVoiceClip) : ClipResult
        /** 404: it waits no more, or its audio can't be read. */
        data object Gone : ClipResult
    }

    enum class AnswerResult { Done, Gone }

    /** `GET /new-voices`: waiting conversations, newest first. */
    suspend fun list(): List<NewVoice> {
        val text = send(Request.Builder().url(url()).get())
        val payload = decode<WireNewVoices>(text)
        return payload.voices.mapNotNull { row ->
            val id = RecordingRef.normalizeUuid(row.id) ?: return@mapNotNull null
            val started = parseInstant(row.startedAt) ?: return@mapNotNull null
            val ended = parseInstant(row.endedAt) ?: return@mapNotNull null
            val deleted = parseInstant(row.deletedAt) ?: return@mapNotNull null
            NewVoice(id = id, startedAt = started, endedAt = ended, deletedAt = deleted, isUnheard = row.isUnheard)
        }
    }

    /** `GET /new-voices/{id}/clip`: base64 Ogg Opus (<= 10 s) and optional words; `Gone` on 404. */
    suspend fun clip(id: String): ClipResult {
        val normalized = RecordingRef.normalizeUuid(id) ?: throw LifeError.Failed(UNREADABLE)
        val text = sendAllowingNotFound(Request.Builder().url(url(normalized, "clip")).get())
            ?: return ClipResult.Gone
        val payload = decode<WireNewVoiceClip>(text)
        val audio = try {
            Base64.getDecoder().decode(payload.audio)
        } catch (_: IllegalArgumentException) {
            throw LifeError.Failed(UNREADABLE)
        }
        return ClipResult.Loaded(NewVoiceClip(audio = audio, words = payload.words))
    }

    /** `POST /new-voices/{id}/keep`: sends the whole conversation into Life's archive; `Gone` on 404. */
    suspend fun keep(id: String): AnswerResult {
        val normalized = RecordingRef.normalizeUuid(id) ?: throw LifeError.Failed(UNREADABLE)
        return sendNoContent(Request.Builder().url(url(normalized, "keep")).post(ByteArray(0).toRequestBody(null)))
    }

    /** `DELETE /new-voices/{id}`: deletes the conversation immediately; `Gone` on 404. */
    suspend fun deleteNow(id: String): AnswerResult {
        val normalized = RecordingRef.normalizeUuid(id) ?: throw LifeError.Failed(UNREADABLE)
        return sendNoContent(Request.Builder().url(url(normalized)).delete())
    }

    private fun url(vararg segments: String): HttpUrl =
        pairing.server.toHttpUrl().newBuilder()
            .addPathSegment("new-voices")
            .apply { segments.forEach(::addPathSegment) }
            .build()

    private inline fun <reified T> decode(text: String): T = try {
        LifeAPI.json.decodeFromString<T>(text)
    } catch (_: IllegalArgumentException) {
        throw LifeError.Failed(UNREADABLE)
    }

    private suspend fun send(builder: Request.Builder): String = withContext(Dispatchers.IO) {
        val request = builder.cacheControl(CacheControl.FORCE_NETWORK).build()
        try {
            runInterruptible {
                http.newCall(request).execute().use { response ->
                    if (response.code == 401) throw LifeError.UnknownPhone
                    if (!response.isSuccessful) {
                        throw LifeError.Failed("Your computer answered ${response.code}.", status = response.code)
                    }
                    response.body.string()
                }
            }
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw LifeError.of(e)
        }
    }

    private suspend fun sendAllowingNotFound(builder: Request.Builder): String? = withContext(Dispatchers.IO) {
        val request = builder.cacheControl(CacheControl.FORCE_NETWORK).build()
        try {
            runInterruptible {
                http.newCall(request).execute().use { response ->
                    if (response.code == 404) return@use null
                    if (response.code == 401) throw LifeError.UnknownPhone
                    if (!response.isSuccessful) {
                        throw LifeError.Failed("Your computer answered ${response.code}.", status = response.code)
                    }
                    response.body.string()
                }
            }
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw LifeError.of(e)
        }
    }

    private suspend fun sendNoContent(builder: Request.Builder): AnswerResult = withContext(Dispatchers.IO) {
        val request = builder.cacheControl(CacheControl.FORCE_NETWORK).build()
        try {
            runInterruptible {
                http.newCall(request).execute().use { response ->
                    if (response.code == 404) return@use AnswerResult.Gone
                    if (response.code == 401) throw LifeError.UnknownPhone
                    if (!response.isSuccessful) {
                        throw LifeError.Failed("Your computer answered ${response.code}.", status = response.code)
                    }
                    AnswerResult.Done
                }
            }
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw LifeError.of(e)
        }
    }

    private companion object {
        const val UNREADABLE = "This phone can’t read your computer’s answer."
        fun parseInstant(raw: String): Instant? = runCatching { Instant.parse(raw) }.getOrNull()
    }
}

@Serializable private data class WireNewVoices(val voices: List<WireNewVoice> = emptyList())

@Serializable private data class WireNewVoice(
    val id: String,
    val startedAt: String,
    val endedAt: String,
    val deletedAt: String,
    val isUnheard: Boolean = false,
)

@Serializable private data class WireNewVoiceClip(
    val audio: String,
    val words: String? = null,
)

/**
 * In-memory list of waiting conversations (`GET /new-voices`), shared across Settings › Pendant, New voices, and the
 * pendant's health card. Never requested while `voice.keptVoices` is `"everyone"` (unchanged mode).
 */
class NewVoices(
    private val server: () -> NewVoicesAPI?,
) {
    /** Null until read or after pairing change / switching back to Everyone. */
    var voices by mutableStateOf<List<NewVoice>?>(null)
        private set

    var problem by mutableStateOf<String?>(null)
        private set

    private var generation = 0

    suspend fun refresh(): List<NewVoice>? {
        val mine = generation
        val (read, why) = try {
            val api = server() ?: throw LifeError.NotPaired
            api.list() to null
        } catch (e: LifeError) {
            null to e.reason
        }
        if (mine != generation) return null
        problem = why
        if (read != null) voices = read
        return read
    }

    /** Removes a voice locally once kept, deleted, or answered 404 by the server. */
    fun remove(id: String) {
        voices = voices?.filterNot { it.id == id }
    }

    /** True when the oldest unheard conversation ended more than 24 hours ago. */
    fun hasUnheardForADay(now: Instant = Instant.now()): Boolean =
        hasUnheardForADay(voices.orEmpty(), now)

    /** Drops all in-memory state on unpair, re-pair, or when switching back to "Everyone". */
    fun forget() {
        generation++
        voices = null
        problem = null
    }

    companion object {
        private val ONE_DAY: Duration = Duration.ofHours(24)
        private val TIME_24H: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm", Locale.US)
        private val SHORT_DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM", Locale.US)

        /** True when any unheard conversation ended strictly more than 24 hours ago. */
        fun hasUnheardForADay(voices: List<NewVoice>, now: Instant = Instant.now()): Boolean =
            voices.any { it.isUnheard && Duration.between(it.endedAt, now) > ONE_DAY }

        /** Second line of the Settings › Pendant › New voices row; null until loaded. */
        fun rowSummary(voices: List<NewVoice>?): String? {
            val list = voices ?: return null
            return when (list.size) {
                0 -> "None waiting"
                else -> "${list.size} waiting"
            }
        }

        /** When a conversation happened: `"Today 15:20"`, `"Yesterday 15:20"`, or `"26 Dec 15:20"`. */
        fun formatWhen(startedAt: Instant, now: Instant, zone: ZoneId = ZoneId.systemDefault()): String {
            val then = startedAt.atZone(zone)
            val today = now.atZone(zone).toLocalDate()
            val time = TIME_24H.format(then)
            return when (then.toLocalDate()) {
                today -> "Today $time"
                today.minusDays(1) -> "Yesterday $time"
                else -> "${SHORT_DAY.format(then)} $time"
            }
        }

        /** When a waiting conversation is deleted: `"Deleted tomorrow at 15:20"`, `"Deleted today at 15:20"`, or `"Deleted 4 Jan at 15:20"`. */
        fun formatDeletedAt(deletedAt: Instant, now: Instant, zone: ZoneId = ZoneId.systemDefault()): String {
            val then = deletedAt.atZone(zone)
            val today = now.atZone(zone).toLocalDate()
            val time = TIME_24H.format(then)
            return when (then.toLocalDate()) {
                today -> "Deleted today at $time"
                today.plusDays(1) -> "Deleted tomorrow at $time"
                else -> "Deleted ${SHORT_DAY.format(then)} at $time"
            }
        }
    }
}
