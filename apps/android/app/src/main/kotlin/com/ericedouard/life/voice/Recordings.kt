package com.ericedouard.life.voice

import com.ericedouard.life.Pairing
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.WireInstant
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.messaging.TimedWords
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * A `life:` ref naming something the voice server recorded (`RecordingRef.swift`):
 * a transcript turn (`<uuid>:<turn>@<instant>`) or a recorded conversation (its bare UUID).
 */
sealed class RecordingRef {
    data class Turn(val jobId: String, val index: Int) : RecordingRef()
    data class Conversation(val id: String) : RecordingRef()

    companion object {
        private val TURN_REGEX = Regex("""([^:\s]+):(\d+)@\S+""")
        private val UUID_REGEX = Regex("""^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$""")

        /** Canonical lowercase UUID string, or null when malformed. */
        fun normalizeUuid(raw: String): String? {
            if (!UUID_REGEX.matches(raw)) return null
            return try {
                UUID.fromString(raw).toString().lowercase()
            } catch (_: IllegalArgumentException) {
                null
            }
        }

        fun parse(ref: String): RecordingRef? {
            normalizeUuid(ref)?.let { return Conversation(it) }
            val match = TURN_REGEX.matchEntire(ref) ?: return null
            val job = normalizeUuid(match.groupValues[1]) ?: return null
            val index = match.groupValues[2].toIntOrNull() ?: return null
            return Turn(job, index)
        }
    }
}

/** A stretch of one job's audio (`GET /transcripts/{jobId}/audio`), in seconds from the file's start. */
data class RecordingSpan(val jobId: String, val start: Double, val end: Double)

/** One turn of a recording as `GET /turns/clip` cuts it (`TurnClip.swift`). */
@Serializable
data class TurnClip(
    val audio: Audio? = null,
    val text: String,
    val words: List<List<Long>>? = null,
) {
    @Serializable
    data class Audio(val jobId: String, val start: Double, val end: Double)

    val wordTimings: List<List<Long>> get() = words.orEmpty()

    /** Its span of the job's audio; null with no audio, invalid job UUID, or an empty span. */
    val span: RecordingSpan?
        get() {
            val a = audio ?: return null
            if (a.end <= a.start) return null
            val job = RecordingRef.normalizeUuid(a.jobId) ?: return null
            return RecordingSpan(job, a.start, a.end)
        }
}

/** One job of a recorded conversation (`GET /conversations/{id}`'s `parts`, ported from `ConversationPart.swift`). */
@Serializable
data class ConversationPart(
    val jobId: String,
    /** The job's kept capture stretches, epoch ms `[from, to]`, in playback order. */
    val segments: List<List<Long>>,
    val separatorMs: Long,
    /** Where each stretch begins in the job's audio (ms); empty means each begins one separator after the one before. */
    val starts: List<Double> = emptyList(),
) {
    /** Its audio from the first moment inside `[rangeStartMs, rangeEndMs)` to the last, in ms; null if none inside. */
    fun audioMillis(rangeStartMs: Long, rangeEndMs: Long): ClosedFloatingPointRange<Double>? {
        if (rangeEndMs <= rangeStartMs) return null
        var cursor = 0.0
        var lowBound: Double? = null
        var highBound: Double? = null
        for ((index, segment) in segments.withIndex()) {
            if (segment.size < 2) continue
            val low = segment.first()
            val high = segment.last()
            if (low >= high) continue
            val begins = starts.getOrNull(index) ?: cursor
            cursor = begins + (high - low + separatorMs).toDouble()
            val inLow = maxOf(low, rangeStartMs)
            val inHigh = minOf(high, rangeEndMs)
            if (inLow >= inHigh) continue
            val hereLow = begins + (inLow - low).toDouble()
            val hereHigh = begins + (inHigh - low).toDouble()
            lowBound = if (lowBound == null) hereLow else minOf(lowBound, hereLow)
            highBound = if (highBound == null) hereHigh else maxOf(highBound, hereHigh)
        }
        return if (lowBound != null && highBound != null) lowBound..highBound else null
    }
}

/** One visible turn of a recorded conversation (`GET /conversations/{id}`'s `turns`, matching `ConversationTurn` in Swift). */
@Serializable
data class ConversationTurn(
    val at: WireInstant,
    val audio: TurnClip.Audio? = null,
    val jobId: String,
    val personId: String? = null,
    val speaker: String,
    val text: String,
    val turnIndex: Int,
    val words: List<List<Long>> = emptyList(),
) {
    /** Builds the `ReadAlongSource` consumed directly by `ReadAlongWords`. */
    fun toReadAlongSource(): ReadAlongSource {
        val clipAudio = audio?.let { a ->
            if (a.end > a.start) {
                RecordingRef.normalizeUuid(a.jobId)?.let { job -> ReadAlongSource.Audio.Clip(job, a.start, a.end) }
            } else {
                null
            }
        }
        return ReadAlongSource(
            audio = clipAudio,
            text = text,
            words = words.takeIf { it.isNotEmpty() },
        )
    }
}

/** A recorded conversation as `GET /conversations/{id}` returns it (`RecordedConversation.swift`). */
@Serializable
data class RecordedConversation(
    val captureStartedAt: WireInstant,
    val captureEndedAt: WireInstant,
    val parts: List<ConversationPart> = emptyList(),
    val turns: List<ConversationTurn> = emptyList(),
) {
    /** Per job, in order, the audio from the first moment inside the capture range to the last. */
    val spans: List<RecordingSpan>
        get() {
            val startMs = captureStartedAt.toEpochMilli()
            val endMs = captureEndedAt.toEpochMilli()
            return parts.mapNotNull { part ->
                val job = RecordingRef.normalizeUuid(part.jobId) ?: return@mapNotNull null
                part.audioMillis(startMs, endMs)?.let { millis ->
                    RecordingSpan(job, millis.start / MILLIS_PER_SECOND, millis.endInclusive / MILLIS_PER_SECOND)
                }
            }
        }

    companion object {
        private const val MILLIS_PER_SECOND = 1_000.0
    }
}

/**
 * What a read-along plays and lights (`ReadAlongSource.swift`):
 * a voice clip's span of its job's audio, or a chat's voice note by file token, with optional `TimedWords` triples.
 */
data class ReadAlongSource(
    val audio: Audio?,
    val text: String,
    val words: List<List<Long>>? = null,
    val before: RequestForOwner.Clip.Before? = null,
) {
    sealed interface Audio {
        data class Clip(val jobId: String, val from: Double, val to: Double) : Audio
        data class ChatFile(val token: String) : Audio
    }

    /** Where the passage begins in its audio (seconds): a clip's `from`, else `0.0`. */
    val start: Double get() = if (audio is Audio.Clip) audio.from else 0.0

    /** Which recording plays (`PlaybackStore.playingID`): a clip's lowercase job UUID and span start, or a note token. */
    val playbackID: String
        get() = when (audio) {
            is Audio.Clip -> "${audio.jobId.lowercase()}-${audio.from}"
            is Audio.ChatFile -> audio.token
            null -> ""
        }

    /** Duration of the clip span in seconds when known and positive. */
    val clipDurationSeconds: Double?
        get() = (audio as? Audio.Clip)?.let { if (it.to > it.from) it.to - it.from else null }

    /** Index of the last word heard `millis` into the passage; null before the first or without timings. */
    fun litWord(atMillis: Long): Int? = words?.let { TimedWords.spokenIndex(it, atMillis) }

    /** Where word `index` begins in seconds into the passage, or null when out of bounds. */
    fun seekTimeOfWord(index: Int): Double? = words?.let { TimedWords.seekSeconds(it, index) }

    companion object {
        fun fromClip(clip: RequestForOwner.Clip): ReadAlongSource {
            val audio = clip.audio?.let { a ->
                RecordingRef.normalizeUuid(a.jobId)?.let { job -> Audio.Clip(job, a.start, a.end) }
            }
            return ReadAlongSource(
                audio = audio,
                text = clip.text,
                words = clip.words?.takeIf { it.isNotEmpty() },
                before = clip.before,
            )
        }
    }
}

/** Voice-server routes for cited recordings (`ServerClient+Recordings.swift` + `transcripts/{id}/audio`). */
class RecordingsAPI(private val pairing: Pairing, http: OkHttpClient) {
    private val http = http.newBuilder().callTimeout(20, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build()

    /** One turn's clip (`GET /turns/clip?jobId=&turnIndex=`). */
    suspend fun turnClip(jobId: String, turnIndex: Int): TurnClip {
        val job = RecordingRef.normalizeUuid(jobId) ?: throw LifeError.Failed(UNREADABLE)
        val url = baseUrl().addPathSegment("turns").addPathSegment("clip")
            .addQueryParameter("jobId", job)
            .addQueryParameter("turnIndex", turnIndex.toString())
            .build()
        return decode(getText(url))
    }

    /** One recorded conversation (`GET /conversations/{id}`). */
    suspend fun recordedConversation(id: String): RecordedConversation {
        val normalized = RecordingRef.normalizeUuid(id) ?: throw LifeError.Failed(UNREADABLE)
        val url = baseUrl().addPathSegment("conversations").addPathSegment(normalized).build()
        return decode(getText(url))
    }

    /** Ogg Opus audio for a voice-server job (`GET /transcripts/{jobId}/audio`). */
    suspend fun jobAudio(jobId: String): ByteArray = withContext(Dispatchers.IO) {
        val job = RecordingRef.normalizeUuid(jobId) ?: throw LifeError.Failed(UNREADABLE)
        val url = baseUrl().addPathSegment("transcripts").addPathSegment(job).addPathSegment("audio").build()
        val request = Request.Builder().url(url).build()
        try {
            runInterruptible {
                http.newCall(request).execute().use { response ->
                    if (response.code == 401) throw LifeError.UnknownPhone
                    if (!response.isSuccessful) throw LifeError.Failed("Your computer answered ${response.code}.", status = response.code)
                    response.body.bytes()
                }
            }
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw LifeError.of(e)
        }
    }

    private fun baseUrl(): HttpUrl.Builder = pairing.server.toHttpUrl().newBuilder()

    private suspend inline fun <reified T> decode(text: String): T = try {
        LifeAPI.json.decodeFromString<T>(text)
    } catch (_: IllegalArgumentException) {
        throw LifeError.Failed(UNREADABLE)
    }

    private suspend fun getText(url: HttpUrl): String = withContext(Dispatchers.IO) {
        val request = Request.Builder().url(url).build()
        try {
            runInterruptible {
                http.newCall(request).execute().use { response ->
                    if (response.code == 401) throw LifeError.UnknownPhone
                    if (!response.isSuccessful) throw LifeError.Failed("Your computer answered ${response.code}.")
                    response.body.string()
                }
            }
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw LifeError.of(e)
        }
    }

    private companion object {
        const val UNREADABLE = "This phone can’t read your computer’s answer."
    }
}
