package com.ericedouard.life.settings.phone

import com.ericedouard.life.maclink.Pairing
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
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * What the voice server heard last (`GET /turns/latest`, row C35).
 * Mirrors `apps/ios/Kit/Sources/ServerAPI/LatestTurns.swift`. Unknown enum values decode safely to `Unknown`.
 */
@Serializable
data class LatestTurns(
    val passages: List<Passage> = emptyList(),
    val wordless: Wordless = Wordless(),
) {
    @Serializable
    enum class Listening {
        @SerialName("waiting") Waiting,
        @SerialName("identifying") Identifying,
        @SerialName("done") Done,
        @SerialName("off") Off,
        Unknown,
    }

    @Serializable
    enum class VoiceState {
        @SerialName("pending") Pending,
        @SerialName("named") Named,
        @SerialName("recognized") Recognized,
        @SerialName("guess") Guess,
        @SerialName("unmatched") Unmatched,
        @SerialName("too_short") TooShort,
        Unknown,
    }

    @Serializable
    data class Speaker(
        val state: VoiceState = VoiceState.Unknown,
        val voice: String = "",
        val name: String? = null,
        val isOwner: Boolean = false,
        val match: Double? = null,
        val isMedia: Boolean = false,
    ) {
        val displayName: String?
            get() = when (state) {
                VoiceState.Named, VoiceState.Recognized -> if (isOwner) "You" else name?.takeIf { it.isNotBlank() }
                VoiceState.Guess -> if (isOwner) "Maybe you" else name?.takeIf { it.isNotBlank() }?.let { "Maybe $it" }
                VoiceState.Pending, VoiceState.Unmatched, VoiceState.TooShort, VoiceState.Unknown -> null
            }

        val spokenName: String
            get() = when (state) {
                VoiceState.TooShort -> "Too short to identify"
                VoiceState.Pending -> "Not identified yet"
                else -> displayName ?: "Unknown voice"
            }
    }

    @Serializable
    data class Turn(
        val turnIndex: Int,
        val text: String,
        val speaker: Speaker,
    )

    @Serializable
    data class Passage(
        val jobId: String,
        val startAt: String,
        val durationSeconds: Int? = null,
        val voices: Listening = Listening.Unknown,
        val turns: List<Turn> = emptyList(),
    ) {
        val startMillis: Long? get() = runCatching { Instant.parse(startAt).toEpochMilli() }.getOrNull()

        /** True when every visible line is marked as media/TV and none is a named/guessed person (#3485). */
        val isMediaStretch: Boolean
            get() {
                val visible = lines
                return visible.isNotEmpty() && visible.all { it.speaker.isMedia && it.speaker.displayName == null }
            }

        /** One-line folded summary for a media stretch ("Sounds like TV, 5 min" or "Sounds like TV"). */
        val mediaFoldLabel: String
            get() {
                val seconds = durationSeconds ?: return "Sounds like TV"
                if (seconds < 60) return "Sounds like TV"
                val minutes = maxOf(1, kotlin.math.round(seconds / 60.0).toInt())
                return "Sounds like TV, $minutes min"
            }

        /** Coalesces consecutive turns from the same speaker and drops punctuation-only stray turns. */
        val lines: List<Turn>
            get() {
                val out = mutableListOf<Turn>()
                var previous: Speaker? = null
                for (raw in turns) {
                    val text = raw.text.trim()
                    if (text.isEmpty()) continue
                    val punctuationOnly = text.all { it.isWhitespace() || isPunctuationChar(it) }
                    if (previous == raw.speaker && out.isNotEmpty()) {
                        val last = out.last()
                        out[out.lastIndex] = last.copy(text = last.text + (if (punctuationOnly) "" else " ") + text)
                    } else if (!punctuationOnly && text.isNotEmpty()) {
                        out += raw.copy(text = text)
                    } else {
                        previous = null
                        continue
                    }
                    previous = raw.speaker
                }
                return out
            }
    }

    @Serializable
    data class Wordless(
        val gatheringSeconds: Double = 0.0,
        val queuedSeconds: Double = 0.0,
        val writingSeconds: Double = 0.0,
        @Serializable(with = BlockerSerializer::class)
        val blockedBy: Blocker? = null,
        val waitingSince: String? = null,
        val gaveUpSeconds: Double = 0.0,
    ) {
        enum class Blocker {
            TranscriptionOff,
            Unknown,
        }

        internal object BlockerSerializer : KSerializer<Blocker> {
            override val descriptor = PrimitiveSerialDescriptor("LatestTurns.Wordless.Blocker", PrimitiveKind.STRING)

            override fun serialize(encoder: Encoder, value: Blocker) = encoder.encodeString(
                when (value) {
                    Blocker.TranscriptionOff -> "transcription_off"
                    Blocker.Unknown -> "unknown"
                },
            )

            override fun deserialize(decoder: Decoder): Blocker = when (decoder.decodeString()) {
                "transcription_off" -> Blocker.TranscriptionOff
                else -> Blocker.Unknown
            }
        }

        val seconds: Double get() = gatheringSeconds + queuedSeconds + writingSeconds
        val waitingSinceMillis: Long? get() = waitingSince?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }
    }

    /** Drops live writing/queued progress when the computer is out of reach, keeping already-heard passages. */
    fun withoutProgress(): LatestTurns = copy(
        passages = passages.map { p ->
            when (p.voices) {
                Listening.Waiting, Listening.Identifying -> p.copy(voices = Listening.Unknown)
                else -> p
            }
        },
        wordless = Wordless(),
    )

    companion object {
        private val json = Json {
            ignoreUnknownKeys = true
            coerceInputValues = true
        }

        fun decode(text: String): LatestTurns = json.decodeFromString(text)

        private fun isPunctuationChar(ch: Char): Boolean {
            val type = Character.getType(ch)
            return type == Character.CONNECTOR_PUNCTUATION.toInt() ||
                type == Character.DASH_PUNCTUATION.toInt() ||
                type == Character.END_PUNCTUATION.toInt() ||
                type == Character.FINAL_QUOTE_PUNCTUATION.toInt() ||
                type == Character.INITIAL_QUOTE_PUNCTUATION.toInt() ||
                type == Character.OTHER_PUNCTUATION.toInt() ||
                type == Character.START_PUNCTUATION.toInt()
        }
    }
}

/** Voice-server client for `GET /turns/latest` (`Cache-Control: no-store`). */
class LatestTurnsAPI(private val pairing: Pairing, http: OkHttpClient) {
    private val client = http.newBuilder()
        .callTimeout(15, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    suspend fun latest(): LatestTurns = withContext(Dispatchers.IO) {
        val url = pairing.server.toHttpUrl().newBuilder()
            .addPathSegment("turns")
            .addPathSegment("latest")
            .build()
        val request = Request.Builder()
            .url(url)
            .header("cache-control", "no-store")
            .get()
            .build()
        try {
            runInterruptible {
                client.newCall(request).execute().use { response ->
                    if (response.code == 401) throw LifeError.UnknownPhone
                    if (!response.isSuccessful) {
                        throw LifeError.Failed("Your computer answered ${response.code}.", status = response.code)
                    }
                    try {
                        LatestTurns.decode(response.body.string())
                    } catch (_: IllegalArgumentException) {
                        throw LifeError.Failed("This phone can’t read what was heard.")
                    }
                }
            }
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw LifeError.of(e)
        }
    }
}

/** Local Hey Life readiness and 7-day wake counts (`read_hey_life_readiness`, row C87/C159). */
@Serializable
data class HeyLifeReadiness(
    val observedAt: String,
    val missedWakeTurns: List<MissedWakeTurn>,
    val wakes: Wakes,
    val provider: Provider,
    val voiceServerReachable: Boolean,
) {
    @Serializable
    data class MissedWakeTurn(
        val jobId: String,
        val turnIndex: Int,
        val at: String,
    )

    @Serializable
    data class Provider(
        val lastAnswerAt: String? = null,
        val lastFailureAt: String? = null,
    )

    @Serializable
    data class Wakes(
        val verified: Int,
        val refusedForVoice: Int,
        val windowDays: Int = 7,
    )

    companion object {
        fun decode(text: String): HeyLifeReadiness = LifeAPI.json.decodeFromString(text)
    }
}

/** Reads `read_hey_life_readiness` from the paired Life host (IDs, counts, and times only — never words). */
suspend fun LifeAPI.readHeyLifeReadiness(): HeyLifeReadiness {
    val text = call("read_hey_life_readiness")
    return try {
        HeyLifeReadiness.decode(text)
    } catch (_: IllegalArgumentException) {
        throw LifeError.Failed("This phone can’t read Hey Life status.")
    }
}
