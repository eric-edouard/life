package com.ericedouard.life.answers

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import java.time.DateTimeException
import java.time.Instant
import java.time.OffsetDateTime

/** Life's cards and answers on the wire: a field added later is ignored, a null where a default stands reads as the
 * default, and an absent value is never written. */
internal val wireJson = Json { ignoreUnknownKeys = true; coerceInputValues = true; explicitNulls = false }

/** A closed list of the server's: a word this app does not know reads as its `unknown`, never a failed card. */
interface WireWord { val wire: String }

abstract class WireWordReader<E>(name: String, private val words: List<E>, private val unknown: E) : KSerializer<E>
    where E : Enum<E>, E : WireWord {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("life.$name", PrimitiveKind.STRING)
    override fun deserialize(decoder: Decoder): E = decoder.decodeString().let { word -> words.firstOrNull { it.wire == word } ?: unknown }
    override fun serialize(encoder: Encoder, value: E) = encoder.encodeString(value.wire)
}

/** An instant on the wire: ISO 8601, with milliseconds or without, to the millisecond. */
typealias WireInstant = @Serializable(with = InstantReader::class) Instant

object InstantReader : KSerializer<Instant> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("life.Instant", PrimitiveKind.STRING)
    override fun deserialize(decoder: Decoder): Instant =
        decoder.decodeString().let { wireInstant(it) ?: throw SerializationException("Not an instant: $it") }
    override fun serialize(encoder: Encoder, value: Instant) = encoder.encodeString(value.toString())
}

fun wireInstant(text: String): Instant? = try {
    OffsetDateTime.parse(text).toInstant().let { Instant.ofEpochMilli(it.plusNanos(500_000).toEpochMilli()) }
} catch (_: DateTimeException) {
    null
}

/** A shape read field by field: one in a form this app does not know is null, never a failed card. */
abstract class FieldByFieldReader<T>(name: String, private val read: (JsonObject) -> T) : KSerializer<T> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("life.$name", PrimitiveKind.STRING)
    override fun deserialize(decoder: Decoder): T = read((decoder as JsonDecoder).decodeJsonElement().jsonObject)
    override fun serialize(encoder: Encoder, value: T) = throw SerializationException("Read from Life, never written.")
}

internal inline fun <reified T> JsonObject.orNull(name: String): T? =
    this[name]?.let { runCatching { wireJson.decodeFromJsonElement<T?>(it) }.getOrNull() }

internal fun JsonObject.instantOrNull(name: String): Instant? = orNull<String>(name)?.let(::wireInstant)

/** The words, trimmed; null when there are none. */
internal fun String.wordsOrNull(): String? = trim().ifEmpty { null }
