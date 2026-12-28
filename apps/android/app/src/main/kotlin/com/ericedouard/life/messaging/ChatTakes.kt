package com.ericedouard.life.messaging

import java.time.Instant
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/**
 * Full per-chat capability flags (`ChatTakes` in `ChatWire.swift`).
 * Decoded per chat (including each `PageChat.Member` on merged pages) so actions never use a hardcoded list.
 */
@Serializable
data class ChatTakes(
    val file: Boolean = false,
    val mentions: Boolean = false,
    @Serializable(with = Reactions.Reader::class) val reaction: Reactions = Reactions.None,
    val reply: Boolean = false,
    val typing: Boolean = false,
    val readReceipts: Boolean = false,
    @Serializable(with = NullableWindowReader::class) val edit: Window? = null,
    @Serializable(with = NullableWindowReader::class) val unsend: Window? = null,
    val formatting: List<String> = emptyList(),
) {
    sealed interface Reactions {
        data object Any : Reactions
        data object None : Reactions
        data class Only(val keys: List<String>) : Reactions

        object Reader : KSerializer<Reactions> {
            override val descriptor: SerialDescriptor = buildClassSerialDescriptor("ChatTakes.Reactions")

            override fun deserialize(decoder: Decoder): Reactions {
                val input = decoder as? JsonDecoder ?: throw SerializationException("Expected JSON")
                return when (val el = input.decodeJsonElement()) {
                    is JsonPrimitive -> if (el.booleanOrNull == true) Any else None
                    is JsonArray -> Only(el.mapNotNull { (it as? JsonPrimitive)?.contentOrNull })
                    else -> None
                }
            }

            override fun serialize(encoder: Encoder, value: Reactions) {
                error("ChatTakes.Reactions is read-only")
            }
        }
    }

    /** Edit/unsend time window (and optional max edit count). Wire `false` decodes as `null`. */
    data class Window(val maxAgeS: Int? = null, val maxCount: Int? = null) {
        /** True when a message sent at `sentAt` is still inside this window at `now`. */
        fun isOpen(sentAt: Instant, now: Instant): Boolean {
            val max = maxAgeS ?: return true
            return (now.toEpochMilli() - sentAt.toEpochMilli()) <= max * 1000L
        }
    }

    object NullableWindowReader : KSerializer<Window?> {
        override val descriptor: SerialDescriptor = buildClassSerialDescriptor("ChatTakes.Window")

        override fun deserialize(decoder: Decoder): Window? {
            val input = decoder as? JsonDecoder ?: throw SerializationException("Expected JSON")
            return when (val el = input.decodeJsonElement()) {
                is JsonNull -> null
                is JsonObject -> Window(
                    maxAgeS = (el["maxAgeS"] as? JsonPrimitive)?.intOrNull,
                    maxCount = (el["maxCount"] as? JsonPrimitive)?.intOrNull,
                )
                is JsonPrimitive -> if (el.booleanOrNull == true) Window() else null
                else -> null
            }
        }

        override fun serialize(encoder: Encoder, value: Window?) {
            error("ChatTakes.Window is read-only")
        }
    }
}
