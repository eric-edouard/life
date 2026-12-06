package com.ericedouard.life.connector

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.time.Instant

/**
 * Life's connector, typed: the one place tool names appear, as on the iPhone (`LifeConnector/LifeAPI.swift`). The
 * wire's shapes are read only as far as the thread draws them; anything else in Life's answer is skipped, and an item
 * of a kind this phone does not draw is left out, never an error.
 */
class LifeAPI(private val client: MCPClient) {
    /** The newest page of his thread. */
    suspend fun readThread(): ThreadPage = parseThread(client.call("read_thread"))

    /** Ask Life (`ask_main_session`): his words; each line it streams goes to `onLine`, the call ends on its answer. */
    suspend fun askMainSession(words: String, answerKey: String, onLine: (MainSessionLine) -> Unit): AskResult {
        val arguments = buildJsonObject {
            put("words", words)
            put("wroteAt", Instant.now().toString())
        }
        val text = client.call("ask_main_session", arguments, answerKey) { line ->
            MainSessionLine.parse(line)?.let(onLine)
        }
        return AskResult.parse(text)
    }

    /** His answer to one card: the option he tapped, under the key of that one tap. */
    suspend fun answerCheck(ref: String, option: String, answerKey: String): AnswerResult {
        val arguments = buildJsonObject {
            put("ref", ref)
            put("options", buildJsonArray { add(JsonPrimitive(option)) })
        }
        return json.decodeFromString(client.call("answer_check", arguments, answerKey) {})
    }

    companion object {
        val json = Json { ignoreUnknownKeys = true }

        fun parseThread(text: String): ThreadPage {
            val root = json.parseToJsonElement(text).jsonObject
            val items = (root["items"] as? JsonArray).orEmpty().mapNotNull { element ->
                val item = element as? JsonObject ?: return@mapNotNull null
                runCatching {
                    when (item["kind"]?.jsonPrimitive?.contentOrNull) {
                        "entry" -> json.decodeFromJsonElement<ThreadItem.Entry>(item)
                        "ask" -> json.decodeFromJsonElement<ThreadItem.Ask>(item)
                        else -> null
                    }
                }.getOrNull()
            }
            val opening = (root["opening"] as? JsonObject)?.let { json.decodeFromJsonElement<Opening>(it) }
            return ThreadPage(items, opening)
        }
    }
}

data class ThreadPage(val items: List<ThreadItem>, val opening: Opening?)

@Serializable data class Opening(val greeting: String = "")

sealed interface ThreadItem {
    val at: String

    /** His words and Life's answer to them (`answer` null while Life is on it). */
    @Serializable data class Entry(
        val id: Int,
        override val at: String,
        val words: String? = null,
        val answer: String? = null,
        val error: String? = null,
    ) : ThreadItem

    /** A card Life asks him: answerable while `state` is `needs_you` and it still holds a card. */
    @Serializable data class Ask(
        val ref: String,
        override val at: String,
        val state: String,
        val isOpen: Boolean? = null,
        val card: Card? = null,
    ) : ThreadItem {
        val isAnswerable: Boolean get() = state == "needs_you" && isOpen != false && card != null
    }
}

@Serializable data class Card(
    val title: String? = null,
    val question: String? = null,
    val context: String? = null,
    val draft: Draft? = null,
    val options: List<CardOption> = emptyList(),
    val recommended: String? = null,
)

/** A message Life would send in his name: shown exactly as it goes. */
@Serializable data class Draft(val channel: String? = null, val to: String? = null, val text: String)

/** One answer of a card; one that `takes` more (a time, a name) is answered on the iPhone or the Mac for now. */
@Serializable data class CardOption(
    val id: String,
    val label: String,
    val outgoing: Boolean = false,
    val takes: JsonElement? = null,
) {
    val isOneTap: Boolean get() = takes == null || takes is JsonNull
}

/** `answer_check`'s answer, as far as the phone says it: whether a send failed, and why. */
@Serializable data class AnswerResult(val ref: String, val send: Send? = null) {
    @Serializable data class Send(val state: String, val reason: String? = null)

    val failure: String? get() = send?.takeIf { it.state == "not_sent" }?.let { it.reason ?: "Not sent." }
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
