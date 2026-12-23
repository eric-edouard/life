package com.ericedouard.life.connector

import com.ericedouard.life.answers.RequestThreadItem
import java.time.Instant
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/** The newest page of his thread. */
suspend fun LifeAPI.readLifeConversation(): ThreadPage = LifeAPI.parseThread(call("read_life_conversation"))

/** Ask Life (`ask_life`): his words; each line it streams goes to `onLine`, the call ends on its answer. */
suspend fun LifeAPI.askLife(words: String, answerKey: String, onLine: (MainSessionLine) -> Unit): AskResult {
    val arguments = buildJsonObject {
        put("words", words)
        put("wroteAt", Instant.now().toString())
    }
    val text = call("ask_life", arguments, answerKey) { line ->
        MainSessionLine.parse(line)?.let(onLine)
    }
    return AskResult.parse(text)
}

fun LifeAPI.Companion.parseThread(text: String): ThreadPage = failingAsLifeError {
    val root = json.parseToJsonElement(text).jsonObject
    val items = (root["items"] as? JsonArray).orEmpty().mapNotNull { element ->
        val item = element as? JsonObject ?: return@mapNotNull null
        runCatching {
            when (item["kind"]?.jsonPrimitive?.contentOrNull) {
                "entry" -> json.decodeFromJsonElement<ThreadItem.Entry>(item)
                "ask" -> RequestThreadItem.of(item)?.let(ThreadItem::OwnerRequest)
                else -> null
            }
        }.getOrNull()
    }
    val opening = (root["opening"] as? JsonObject)?.let { json.decodeFromJsonElement<Opening>(it) }
    ThreadPage(items, opening)
}

data class ThreadPage(val items: List<ThreadItem>, val opening: Opening?)

@Serializable data class Opening(val greeting: String = "", val subtitle: String? = null)

sealed interface ThreadItem {
    val at: String

    /** His words and Life's answer to them (`answer` null while Life is on it). With no words of his, what came later:
     * on his ask `follows`, or a notice of its own when that is null too. */
    @Serializable data class Entry(
        val id: Int,
        override val at: String,
        val words: String? = null,
        val answer: String? = null,
        val error: String? = null,
        val follows: Int? = null,
    ) : ThreadItem

    /** A card Life asks him, open or closed. */
    data class OwnerRequest(val item: RequestThreadItem) : ThreadItem {
        override val at: String get() = item.at?.toString().orEmpty()
    }
}

/** A line the session streams before its answer (`MainSessionWire.swift`). */
sealed interface MainSessionLine {
    data class Status(val state: String) : MainSessionLine
    data object Thinking : MainSessionLine
    data class Step(val verb: String, val what: String) : MainSessionLine
    data class Words(val text: String) : MainSessionLine

    companion object {
        fun parse(text: String): MainSessionLine? {
            val o = runCatching { LifeAPI.json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return null
            fun field(name: String) = o[name]?.jsonPrimitive?.contentOrNull
            return when (field("kind")) {
                "status" -> field("state")?.let(::Status)
                "thinking" -> Thinking
                "step" -> Step(field("verb").orEmpty(), field("what").orEmpty())
                "words" -> field("text")?.let(::Words)
                else -> null
            }
        }
    }
}

/** The ask's end: Life's reply, still working (a replayed key), or why it failed. */
sealed interface AskResult {
    data class Reply(val entry: Int, val text: String) : AskResult
    data object Working : AskResult
    data class Error(val what: String) : AskResult

    companion object {
        fun parse(text: String): AskResult {
            val o = runCatching { LifeAPI.json.parseToJsonElement(text).jsonObject }.getOrNull()
                ?: return Error("Life did not say why.")
            val kind = o["kind"]?.jsonPrimitive?.contentOrNull
            val entry = o["entry"]?.jsonPrimitive?.contentOrNull?.toIntOrNull()
            return when {
                kind == null && entry != null -> Working
                kind == "reply" && entry != null -> Reply(entry, o["text"]?.jsonPrimitive?.contentOrNull.orEmpty())
                else -> Error(o["what"]?.jsonPrimitive?.contentOrNull ?: "Life did not say why.")
            }
        }
    }
}
