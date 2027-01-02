package com.ericedouard.life.settings

import java.math.BigDecimal
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull

// A setting's value as Life stores it: any JSON, `JsonNull` when not set. Read through its control, never by key.

val JsonElement.isOn: Boolean get() = this == JsonPrimitive(true)
val JsonElement.text: String? get() = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
val JsonElement.amount: Double? get() = (this as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull
val JsonElement.whole: Int? get() = amount?.toInt()
val JsonElement.items: List<JsonElement> get() = this as? JsonArray ?: emptyList()
val JsonElement.parts: Map<String, JsonElement> get() = this as? JsonObject ?: emptyMap()

/** A number as Life writes one: 3, never 3.0, so it equals the one Life sends. */
fun settingNumber(number: Double): JsonPrimitive =
    if (number % 1.0 == 0.0 && kotlin.math.abs(number) < 1e15) JsonPrimitive(number.toLong()) else JsonPrimitive(number)

/** The list with `item` in it or not, everything else as it is. */
fun JsonElement.with(item: JsonElement, isIn: Boolean): JsonElement =
    JsonArray(items.filter { it != item } + if (isIn) listOf(item) else emptyList())

/** The object with `part` set, or gone when null, every other part as it is. */
fun JsonElement.with(part: String, value: JsonElement?): JsonElement =
    JsonObject(if (value == null) parts - part else parts + (part to value))

/** A value in words, without its setting's own: null when not set. */
fun wordsOf(value: JsonElement): String? = when (value) {
    is JsonNull -> null
    is JsonPrimitive -> when {
        value.isString -> value.content.ifEmpty { null }
        value.amount != null -> settingNumber(value.amount!!).content
        else -> if (value.isOn) "On" else "Off"
    }
    is JsonArray -> value.mapNotNull(::wordsOf).joinToString(", ").ifEmpty { null }
    is JsonObject -> value.keys.sorted().mapNotNull { key -> wordsOf(value.getValue(key))?.let { "$key $it" } }
        .joinToString(", ").ifEmpty { null }
}

/** "a", "a and b", "a, b and c". */
internal fun listed(words: List<String>): String =
    if (words.size < 2) words.joinToString() else "${words.dropLast(1).joinToString()} and ${words.last()}"

/** A number as he types it, with a point or a comma before its cents; null when it isn't one, or could be read two ways ("1,000"). */
fun typedNumber(words: String): Double? {
    val bare = words.trim().removePrefix("$").removeSuffix("%").trim()
    if (!Regex("""\d{1,12}([.,]\d{1,2})?""").matches(bare)) return null
    return BigDecimal(bare.replace(',', '.')).toDouble()
}

/** One tap less (-1) or more (1): tenths below 1 where a value goes there, a quarter hour for minutes. */
fun stepped(value: Double, by: Int, range: ClosedFloatingPointRange<Double>): Double {
    val isFine = range.start > 0 && range.start < 1 && (if (by > 0) value < 1 else value <= 1)
    val size = if (isFine) 0.1 else if (range.endInclusive >= 1000) 15.0 else 1.0
    return (Math.round((value + by * size) * 10) / 10.0).coerceIn(range)
}

/** What the computer lacks to keep only the owner's conversations (`read_settings.myConversationsNeeds`). */
enum class MyConversationsNeeds(val wire: String) {
    Nothing("nothing"),
    LocalSpeech("local_speech"),
    OwnerVoice("owner_voice");

    val note: String?
        get() = when (this) {
            Nothing -> null
            LocalSpeech -> "Your computer can’t tell voices apart, so Life can’t know which conversations are yours."
            OwnerVoice -> "Life needs to know your voice first."
        }

    companion object {
        fun of(wire: String?): MyConversationsNeeds? = entries.firstOrNull { it.wire == wire }
    }
}
