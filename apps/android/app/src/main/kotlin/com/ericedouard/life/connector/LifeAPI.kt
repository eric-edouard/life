package com.ericedouard.life.connector

import kotlinx.serialization.SerialName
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
class LifeAPI(private val client: MCPClient, val pairingId: String) {
    /** The newest page of his thread. */
    suspend fun readLifeConversation(): ThreadPage = parseThread(client.call(pairingId, "read_life_conversation"))

    /** Ask Life (`ask_life`): his words; each line it streams goes to `onLine`, the call ends on its answer. */
    suspend fun askLife(words: String, answerKey: String, onLine: (MainSessionLine) -> Unit): AskResult {
        val arguments = buildJsonObject {
            put("words", words)
            put("wroteAt", Instant.now().toString())
        }
        val text = client.call(pairingId, "ask_life", arguments, answerKey) { line ->
            MainSessionLine.parse(line)?.let(onLine)
        }
        return AskResult.parse(text)
    }

    /** His answer to one card: the option he tapped, on the version of the card he saw (Life refuses any other), under
     * the key of that one tap. */
    suspend fun answerRequestForOwner(ref: String, cardVersion: String?, option: String, answerKey: String): AnswerResult {
        val arguments = buildJsonObject {
            put("ref", ref)
            put("options", buildJsonArray { add(JsonPrimitive(option)) })
            cardVersion?.let { put("cardVersion", it) }
        }
        val text = client.call(pairingId, "answer_request_for_owner", arguments, answerKey) {}
        return failingAsLifeError { json.decodeFromString(text) }
    }

    /** One of his settings as Life keeps it (`read_settings`), null when Life has none by that key. */
    suspend fun readSetting(key: String): JsonElement? {
        val text = client.call(pairingId, "read_settings", buildJsonObject { put("key", key) })
        return failingAsLifeError {
            val settings = json.parseToJsonElement(text).jsonObject["settings"] as? JsonArray
            (settings?.firstOrNull() as? JsonObject)?.get("value")
        }
    }

    /** His tap on one of his settings, kept by Life (`change_setting`, no words: a tap). */
    suspend fun changeSetting(key: String, value: JsonElement) {
        val arguments = buildJsonObject {
            put("changes", buildJsonArray { add(buildJsonObject { put("key", key); put("value", value) }) })
        }
        client.call(pairingId, "change_setting", arguments)
    }

    companion object {
        /** A null where a default stands reads as the default: one never drops a whole card. */
        val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }

        fun parseThread(text: String): ThreadPage = failingAsLifeError {
            val root = json.parseToJsonElement(text).jsonObject
            val items = (root["items"] as? JsonArray).orEmpty().mapNotNull { element ->
                val item = element as? JsonObject ?: return@mapNotNull null
                runCatching {
                    when (item["kind"]?.jsonPrimitive?.contentOrNull) {
                        "entry" -> json.decodeFromJsonElement<ThreadItem.Entry>(item)
                        "ask" -> json.decodeFromJsonElement<ThreadItem.OwnerRequest>(item)
                        else -> null
                    }
                }.getOrNull()
            }
            val opening = (root["opening"] as? JsonObject)?.let { json.decodeFromJsonElement<Opening>(it) }
            ThreadPage(items, opening)
        }
    }
}

data class ThreadPage(val items: List<ThreadItem>, val opening: Opening?)

@Serializable data class Opening(val greeting: String = "", val subtitle: String? = null)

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
    @Serializable data class OwnerRequest(
        val ref: String,
        override val at: String,
        val state: String,
        val isOpen: Boolean? = null,
        @SerialName("requestForOwner") val card: RequestForOwner? = null,
    ) : ThreadItem {
        val isAnswerable: Boolean get() = state == "needs_you" && isOpen != false && card != null

        /** He answered it with its send, and Life never saw it go: said on the card wherever and whenever he looks. Words
         * beside the option go to the asker and send nothing. */
        val isSendUnconfirmed: Boolean
            get() = isOpen == false && card?.sent == null && card?.answer?.let { given ->
                given.note.isNullOrBlank() && card.options.any { it.outgoing && it.id in given.options }
            } == true
    }
}

@Serializable data class RequestForOwner(
    /** The digest of the card as Life showed it: his answer names it, so he never answers words he did not see. */
    val cardVersion: String? = null,
    val title: String? = null,
    val question: String? = null,
    val context: String? = null,
    @SerialName("draft") private val draftFields: JsonObject? = null,
    val options: List<OwnerAnswerOption> = emptyList(),
    val recommended: String? = null,
    /** He may pick several and send them together: not drawn here yet, so only its plain no is one tap. */
    val multiSelect: Boolean = false,
    /** Who the draft goes to is Life's guess, asked beside it: its send waits for the iPhone or the Mac. */
    val confirm: List<JsonElement> = emptyList(),
    /** What he answered, and whether its send went: on a closed card. */
    val answer: Given? = null,
    val sent: JsonObject? = null,
) {
    @Serializable data class Given(val options: List<String> = emptyList(), val note: String? = null)

    val draft: Draft? get() = draftFields?.let(Draft::of)

    /** The answers he can give here with one tap. An outgoing one (it sends the draft) only when this phone shows the
     * draft whole: Life sends only a draft exactly as he saw it. */
    val oneTapOptions: List<OwnerAnswerOption>
        get() = options.filter { it.isOneTap && (!it.outgoing || canSendHere) && (!multiSelect || it.plainNo) }

    /** Whether the draft is shown whole and to someone Life knows. */
    val canSendHere: Boolean get() = draft?.isShownWhole != false && confirm.isEmpty()

    /** The answer drawn full width: Life's pick, or the first when it has none. A pick this phone cannot offer leaves
     * none, so no other answer takes its place. */
    val primaryOption: OwnerAnswerOption?
        get() = (recommended ?: options.firstOrNull()?.id).let { pick -> oneTapOptions.firstOrNull { it.id == pick } }
}

/**
 * A message Life would send in his name (`StoredDraft`, `memory/draft.ts`), as this phone draws it: every field that
 * goes out is drawn verbatim. A draft holding anything else (files, mentions, a reply with no quote, a field added
 * later) is not shown whole, and its send waits for the iPhone or the Mac.
 */
data class Draft(
    val channel: String?,
    val to: String?,
    val from: String?,
    val cc: String?,
    val subject: String?,
    val text: String?,
    val reaction: String?,
    val quoted: Quoted?,
    /** Shown beneath the draft, never sent. */
    val translation: String?,
    /** Why Life cannot send it itself: his to copy and send. */
    val sendBlocked: String?,
    val isShownWhole: Boolean,
) {
    @Serializable data class Quoted(
        val sender: String,
        val subject: String? = null,
        val text: String,
        val file: QuotedFile? = null,
    ) {
        /** Its words, or its file's name when it is a file alone. */
        val words get() = text.ifEmpty { file?.name.orEmpty() }
    }

    /** A quoted message's first file: its name is what is drawn. */
    @Serializable data class QuotedFile(val name: String)

    companion object {
        /** Fields drawn verbatim, and fields only about the chat (never sent): anything else keeps the send off. */
        private val drawn = setOf(
            "channel", "to", "from", "cc", "subject", "text", "reaction", "quoted", "translation", "sendBlocked",
            "chat", "people", "recent", "onMessage",
        )

        /** The quote's fields drawn: one added on the wire keeps the send off until it is drawn here. */
        private val quotedDrawn = setOf("sender", "subject", "text", "file")

        fun of(o: JsonObject): Draft {
            fun field(name: String) = (o[name] as? JsonPrimitive)?.contentOrNull
            val quoted = (o["quoted"] as? JsonObject)?.let { runCatching { LifeAPI.json.decodeFromJsonElement<Quoted>(it) }.getOrNull() }
            val unknown = o.filterValues { it !is JsonNull }.keys - drawn +
                ((o["quoted"] as? JsonObject)?.filterValues { it !is JsonNull }?.keys.orEmpty() - quotedDrawn)
            // A reply names the message it answers: drawn only through its quote.
            val isReplyUnquoted = field("onMessage") != null && quoted == null
            return Draft(
                channel = field("channel"), to = field("to"), from = field("from"), cc = field("cc"),
                subject = field("subject"), text = field("text"), reaction = field("reaction"), quoted = quoted,
                translation = field("translation"), sendBlocked = field("sendBlocked"),
                isShownWhole = unknown.isEmpty() && !isReplyUnquoted && field("sendBlocked") == null &&
                    (o["quoted"] == null || o["quoted"] is JsonNull || quoted != null),
            )
        }
    }
}

/** One answer of a card. One that `takes` more (a time, a name), or acts on something this phone cannot do or show yet
 * (a sign-in, his face or finger, an unlock, the computer's screen, a calendar event), waits for the iPhone or the Mac. */
@Serializable data class OwnerAnswerOption(
    val id: String,
    val label: String,
    val outgoing: Boolean = false,
    val takes: JsonElement? = null,
    val signsIn: Boolean = false,
    val verifiesOwner: Boolean = false,
    val unlocksHost: Boolean = false,
    val showsComputer: Boolean = false,
    val adds: Boolean = false,
    val plainNo: Boolean = false,
) {
    val isOneTap: Boolean
        get() = (takes == null || takes is JsonNull) &&
            !signsIn && !verifiesOwner && !unlocksHost && !showsComputer && !adds
}

/** `answer_request_for_owner`'s answer, as far as the phone says it: what did not go as he asked, and why
 * (`LifeActions.ending`, the iPhone's). Only `sent` is a send that went; a state this app does not know may have gone. */
@Serializable data class AnswerResult(
    val ref: String,
    val send: Send? = null,
    val doneSeen: DoneSeen? = null,
    val changed: Changed? = null,
    val start: Start? = null,
) {
    @Serializable data class Send(val state: String, val reason: String? = null)

    /** What Life saw when it looked for the step he says is done. */
    @Serializable data class DoneSeen(val state: String? = null, val line: String? = null)

    @Serializable data class Changed(val ended: Ended? = null)

    @Serializable data class Ended(val error: String? = null)

    @Serializable data class Start(val state: String? = null)

    val failure: String?
        get() = sendFailure
            ?: doneSeen?.takeIf { it.state != "seen" }?.line
            ?: changed?.ended?.error
            ?: when (start?.state) {
                "not_started" -> "Life has your answer, but the work did not start."
                "unconfirmed" -> "Life has your answer, but the work is not confirmed as started."
                else -> null
            }

    private val sendFailure: String?
        get() = send?.let {
            val reason = it.reason?.trim()?.ifEmpty { null }
            when (it.state) {
                "sent" -> null
                "not_sent" -> if (reason == null) "It did not go. Nothing was sent." else "Not sent: $reason"
                "may_have_gone" -> reason ?: "Life isn’t sure if this sent."
                "pending" -> "The send had not ended when Life answered. Check the chat before sending again."
                else -> "Life answered in a way this app does not read. It may have gone."
            }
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
