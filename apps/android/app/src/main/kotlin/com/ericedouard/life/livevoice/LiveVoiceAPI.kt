package com.ericedouard.life.livevoice

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.readable
import com.ericedouard.life.settings.IntegrationAppearance
import com.ericedouard.life.connector.AskedFrom
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Base64
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** `GET /live-voice` (200 when a live voice is ready; 204 otherwise). */
@Serializable
data class LiveVoiceInfo(
    val id: String,
    val name: String,
    val appearance: IntegrationAppearance? = null,
)

/** Voice gender on the wire; unknown values decode as null. */
enum class VoiceGender(val wire: String) {
    FEMALE("female"),
    MALE("male"),
    NEUTRAL("neutral");

    object NullableReader : KSerializer<VoiceGender?> {
        override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("life.VoiceGender", PrimitiveKind.STRING)
        override fun deserialize(decoder: Decoder): VoiceGender? {
            val raw = (decoder as? JsonDecoder)?.decodeJsonElement()?.let { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
                ?: runCatching { decoder.decodeString() }.getOrNull()
            return entries.firstOrNull { it.wire == raw }
        }
        override fun serialize(encoder: Encoder, value: VoiceGender?) {
            if (value != null) encoder.encodeString(value.wire)
        }
    }
}

/** Voice pitch on the wire; unknown values decode as null. */
enum class VoicePitch(val wire: String) {
    LOW("low"),
    MEDIUM("medium"),
    HIGH("high");

    object NullableReader : KSerializer<VoicePitch?> {
        override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("life.VoicePitch", PrimitiveKind.STRING)
        override fun deserialize(decoder: Decoder): VoicePitch? {
            val raw = (decoder as? JsonDecoder)?.decodeJsonElement()?.let { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
                ?: runCatching { decoder.decodeString() }.getOrNull()
            return entries.firstOrNull { it.wire == raw }
        }
        override fun serialize(encoder: Encoder, value: VoicePitch?) {
            if (value != null) encoder.encodeString(value.wire)
        }
    }
}

/** One voice of the live voice he talks with (`GET /live-voice/voices`). */
@Serializable
data class LiveVoiceVoice(
    val id: String,
    val name: String,
    val detail: String? = null,
    val language: String? = null,
    @Serializable(with = VoiceGender.NullableReader::class) val gender: VoiceGender? = null,
    @Serializable(with = VoicePitch.NullableReader::class) val pitch: VoicePitch? = null,
    val place: String? = null,
    val age: Int? = null,
)

/** `GET /live-voice/voices` response. */
@Serializable
data class LiveVoiceVoicesResponse(
    val voices: List<LiveVoiceVoice> = emptyList(),
)

/** `POST /live-voice/input` 200 response. */
@Serializable
data class LiveVoiceInputResponse(
    val taken: String,
)

/** One newline-delimited JSON event streamed by `GET /live-voice/conversation`. */
sealed interface LiveVoiceEvent {
    data class Ready(val conversation: String, val speed: Double) : LiveVoiceEvent
    data object Alive : LiveVoiceEvent
    data class Heard(val text: String) : LiveVoiceEvent
    data class Said(val text: String) : LiveVoiceEvent
    class Sound(val pcm: ByteArray) : LiveVoiceEvent
    data object Interrupted : LiveVoiceEvent
    data class Asked(val ask: Int, val words: String) : LiveVoiceEvent
    data class Step(val ask: Int, val text: String) : LiveVoiceEvent
    data class Answered(val ask: Int) : LiveVoiceEvent
    data class Ended(val reason: String, val message: String? = null, val setup: LiveVoiceSetup? = null) : LiveVoiceEvent
}

/** Decodes one NDJSON line from `GET /live-voice/conversation`. Unknown kinds and blank lines return null. */
fun parseLiveVoiceEventLine(raw: String): LiveVoiceEvent? {
    val line = raw.removeSuffix("\r").trim()
    if (line.isEmpty()) return null
    val obj = runCatching { LifeAPI.json.parseToJsonElement(line) as? JsonObject }.getOrNull() ?: return null
    fun str(key: String) = (obj[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    fun int(key: String) = (obj[key] as? JsonPrimitive)?.intOrNull
    fun dbl(key: String) = (obj[key] as? JsonPrimitive)?.doubleOrNull

    return when (str("kind")) {
        "ready" -> {
            val conversation = str("conversation")?.takeIf { it.isNotEmpty() } ?: return null
            val speed = (dbl("speed") ?: 1.0).coerceIn(LIVE_VOICE_MIN_SPEED, LIVE_VOICE_MAX_SPEED)
            LiveVoiceEvent.Ready(conversation, speed)
        }
        "alive" -> LiveVoiceEvent.Alive
        "heard" -> str("text")?.let(LiveVoiceEvent::Heard)
        "said" -> str("text")?.let(LiveVoiceEvent::Said)
        "sound" -> {
            val encoded = str("pcm")?.takeIf { it.isNotEmpty() } ?: return null
            val bytes = runCatching { Base64.getDecoder().decode(encoded) }.getOrNull() ?: return null
            if (bytes.isEmpty() || bytes.size > LIVE_VOICE_MAX_PCM_BYTES) return null
            LiveVoiceEvent.Sound(bytes)
        }
        "interrupted" -> LiveVoiceEvent.Interrupted
        "asked" -> {
            val ask = int("ask") ?: return null
            val words = str("words")?.takeIf { it.isNotEmpty() } ?: return null
            LiveVoiceEvent.Asked(ask, words)
        }
        "step" -> {
            val ask = int("ask") ?: return null
            val text = str("text")?.takeIf { it.isNotEmpty() } ?: return null
            LiveVoiceEvent.Step(ask, text)
        }
        "answered" -> int("ask")?.let(LiveVoiceEvent::Answered)
        "ended" -> {
            val reason = str("reason") ?: return null
            val message = str("message")?.takeIf { it.isNotBlank() }
            // A need this app doesn't know is no step: the message alone shows.
            val need = LiveVoiceSetup.Need.entries.firstOrNull { it.wire == str("setup") }
            LiveVoiceEvent.Ended(reason, message, need?.let { LiveVoiceSetup(it, str("provider")) })
        }
        else -> null
    }
}

internal const val LIVE_VOICE_MIN_SPEED = 0.7
internal const val LIVE_VOICE_MAX_SPEED = 1.5
internal const val LIVE_VOICE_MAX_PCM_BYTES = 64 * 1024
/** The computer says it is alive every 5 s: silent for two of those, the connection is lost. */
internal const val LIVE_VOICE_STREAM_IDLE_SECONDS = 10L
private const val LIVE_VOICE_INPUT_TIMEOUT_SECONDS = 8L
/** His computer asks the provider whether the key works before it keeps it. */
private const val LIVE_VOICE_KEY_TIMEOUT_SECONDS = 20L
private const val LIVE_VOICE_VOICES_MAX_BYTES = 2L * 1024L * 1024L
private const val LIVE_VOICE_SAMPLE_MAX_BYTES = 4L * 1024L * 1024L
internal const val LIVE_VOICE_LINK_ONLY =
    "Live voice works only on a phone paired by scanning your computer’s QR code."

/** `GET /live-voice`: the live voice he talks with, or null on 204. */
suspend fun LifeAPI.readLiveVoice(): LiveVoiceInfo? {
    val reply = exchange("/live-voice", body = null, seconds = MCPClient.READ_TIMEOUT_SECONDS, isSecret = true, refusal = LIVE_VOICE_LINK_ONLY)
    return when (reply.code) {
        204 -> null
        200 -> readable<LiveVoiceInfo>(reply.text)
        401 -> throw LifeError.Failed(MCPClient.NOT_SIGNED_IN, 401, hasGone = false)
        403 -> throw LifeError.Failed(LIVE_VOICE_LINK_ONLY, 403)
        else -> throw LifeError.Failed("Life answered ${reply.code}.", reply.code)
    }
}

/** `GET /live-voice/conversation`: streams NDJSON events over the Mac link until EOF or cancellation. */
suspend fun LifeAPI.watchLiveVoiceConversation(greets: Boolean, resume: String?, onEvent: (LiveVoiceEvent) -> Unit) {
    val path = "/live-voice/conversation?greets=${if (greets) 1 else 0}" + (resume?.let { "&resume=$it" } ?: "")
    watch(path, idleSeconds = LIVE_VOICE_STREAM_IDLE_SECONDS, refusal = LIVE_VOICE_LINK_ONLY, retryOnDrop = false) { response ->
        if (response.code !in 200..299) throw MCPClient.refusalOf(response)
        val source = response.body.source()
        while (true) {
            val line = source.readUtf8Line() ?: break
            parseLiveVoiceEventLine(line)?.let(onEvent)
        }
    }
}

/** `POST /live-voice/input`: sends numbered PCM, typed text, or an empty mute heartbeat. Returns false on 409 (ended). */
suspend fun LifeAPI.sendLiveVoiceInput(
    conversation: String,
    n: Int,
    pcm: ByteArray? = null,
    text: String? = null,
): Boolean {
    val body = buildJsonObject {
        put("conversation", conversation)
        put("n", n)
        if (pcm != null && pcm.isNotEmpty()) {
            put("pcm", Base64.getEncoder().encodeToString(pcm))
        }
        if (text != null) {
            put("text", text)
        }
    }.toString()
    val reply = exchange(
        path = "/live-voice/input",
        body = body,
        seconds = LIVE_VOICE_INPUT_TIMEOUT_SECONDS,
        isSecret = true,
        refusal = LIVE_VOICE_LINK_ONLY,
    )
    return when (reply.code) {
        200 -> true
        409 -> false
        401 -> throw LifeError.Failed(MCPClient.NOT_SIGNED_IN, 401, hasGone = false)
        403 -> throw LifeError.Failed(LIVE_VOICE_LINK_ONLY, 403)
        else -> throw LifeError.Failed("Life answered ${reply.code}.", reply.code)
    }
}

/** Outcome of `POST /live-voice/screen`. */
enum class LiveVoiceScreenResult {
    /** 204 (or 2xx): accepted by the computer. */
    Accepted,
    /** 404 (older computer without the route) or 409 (conversation ended): stop sending for this conversation. */
    Stop,
    /** Any other HTTP error: silent, retry at the next look. */
    Failed,
}

internal fun buildLiveVoiceScreenBody(conversation: String, screen: AskedFrom): String = buildJsonObject {
    put("conversation", conversation)
    put(
        "screen",
        buildJsonObject {
            screen.open?.takeIf { it.isNotEmpty() }?.let { put("open", it) }
            screen.tab?.takeIf { it.isNotEmpty() }?.let { put("tab", it) }
            screen.title?.takeIf { it.isNotEmpty() }?.let { put("title", it) }
            screen.visible?.filter { it.isNotEmpty() }?.take(20)?.takeIf { it.isNotEmpty() }?.let { refs ->
                putJsonArray("visible") { refs.forEach { add(it) } }
            }
        },
    )
}.toString()

/** `POST /live-voice/screen`: sends what is on screen for his next spoken question (204 accepted; 404/409 stop). */
suspend fun LifeAPI.sendLiveVoiceScreen(
    conversation: String,
    screen: AskedFrom,
): LiveVoiceScreenResult {
    val reply = exchange(
        path = "/live-voice/screen",
        body = buildLiveVoiceScreenBody(conversation, screen),
        seconds = LIVE_VOICE_INPUT_TIMEOUT_SECONDS,
        isSecret = true,
        refusal = LIVE_VOICE_LINK_ONLY,
    )
    return when (reply.code) {
        in 200..299 -> LiveVoiceScreenResult.Accepted
        404, 409 -> LiveVoiceScreenResult.Stop
        else -> LiveVoiceScreenResult.Failed
    }
}

/** `POST /live-voice/end`: ends the active conversation (204). */
suspend fun LifeAPI.endLiveVoice(conversation: String, byDevice: Boolean) {
    val body = buildJsonObject {
        put("conversation", conversation)
        if (byDevice) put("by", "device")
    }.toString()
    exchange(
        path = "/live-voice/end",
        body = body,
        seconds = LIVE_VOICE_INPUT_TIMEOUT_SECONDS,
        isSecret = true,
        refusal = LIVE_VOICE_LINK_ONLY,
    )
}

/** `POST /live-voice/key`: 204 once kept or removed (null); refused with the provider's reason. Never sent again. */
suspend fun LifeAPI.changeLiveVoiceKey(provider: String, key: String?) {
    val reply = exchange(
        path = "/live-voice/key",
        // A key left out is not a key removed: null says it.
        body = buildJsonObject { put("provider", provider); put("key", key) }.toString(),
        seconds = LIVE_VOICE_KEY_TIMEOUT_SECONDS,
        isSecret = true,
        refusal = LIVE_VOICE_LINK_ONLY,
    )
    when (reply.code) {
        in 200..299 -> {}
        401 -> throw LifeError.Failed(MCPClient.NOT_SIGNED_IN, 401, hasGone = false)
        403 -> throw LifeError.Failed(LIVE_VOICE_LINK_ONLY, 403)
        else -> throw LifeError.Failed(reply.text.ifBlank { "Life answered ${reply.code}." }, reply.code)
    }
}

/** `GET /live-voice/voices`: the voices of the live voice he talks with (up to 2 MiB). */
suspend fun LifeAPI.readLiveVoiceVoices(): List<LiveVoiceVoice> =
    watch("/live-voice/voices", idleSeconds = 15L, refusal = LIVE_VOICE_LINK_ONLY) { response ->
        when (response.code) {
            204 -> emptyList()
            200 -> {
                val source = response.body.source()
                if (source.request(LIVE_VOICE_VOICES_MAX_BYTES + 1)) {
                    throw LifeError.Failed("Life's answer is too long.")
                }
                readable<LiveVoiceVoicesResponse>(source.readUtf8()).voices
            }
            403 -> throw LifeError.Failed(LIVE_VOICE_LINK_ONLY, 403)
            else -> throw MCPClient.refusalOf(response)
        }
    }

/** `GET /live-voice/voices/:id/sample`: fetches a WAV sample for the voice over the Mac link. */
suspend fun LifeAPI.readLiveVoiceSample(voiceId: String): ByteArray {
    val encoded = URLEncoder.encode(voiceId, StandardCharsets.UTF_8.name()).replace("+", "%20")
    return watch("/live-voice/voices/$encoded/sample", idleSeconds = 15L, refusal = LIVE_VOICE_LINK_ONLY) { response ->
        if (response.code !in 200..299) throw MCPClient.refusalOf(response)
        val source = response.body.source()
        if (source.request(LIVE_VOICE_SAMPLE_MAX_BYTES + 1)) {
            throw LifeError.Failed("Voice sample is too large.")
        }
        source.readByteArray()
    }
}
