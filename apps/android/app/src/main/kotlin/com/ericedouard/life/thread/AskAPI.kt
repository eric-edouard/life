package com.ericedouard.life.thread

import com.ericedouard.life.answers.WireInstant
import com.ericedouard.life.answers.wireJson
import java.util.UUID
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.connector.failingAsLifeError

/** Where he asked from: the tab, and the thing open with its title, which Life reads as context, never his words. */
@Serializable data class AskedFrom(val open: String? = null, val tab: String? = null, val title: String? = null)

/** What changed on his phone since his last ask, by the server's closed lists (`PHONE_CHANGE_KEYS`, `PHONE_CHANGE_VALUES`):
 * a permission's state or a page he opened. It goes with his next words, as data, never as his words. */
@Serializable data class PhoneChange(val at: WireInstant, val key: String, val value: String)

/** One call to `ask_life` (`MainSessionWire.swift`): his words, his Stop, that he opened the app on the thread, or, with
 * nothing in it, that he is here. */
@Serializable
data class AskRequest(
    val words: String? = null,
    /** With his words or alone; their `size` stays here. */
    val files: List<ThreadFile>? = null,
    /** When he wrote them: words written out of reach go later, and Life hears both times. */
    val wroteAt: WireInstant? = null,
    val screen: AskedFrom? = null,
    val matter: String? = null,
    /** The interrupted entry his Continue takes up. */
    val continues: Int? = null,
    val phoneChanges: List<PhoneChange>? = null,
    val stop: Boolean? = null,
    val opened: Boolean? = null,
    /** His Done or Later on one ring of a reminder, alone. */
    val reminder: ReminderAnswer? = null,
    /** His reaction to one of Life's entries, alone (A078). */
    val react: Reaction? = null,
) {
    @Serializable data class Reaction(val entry: Int, val with: String)
}

/** His Done or Later on one ring, as the phone showed it: safe to send again, and a late one changes no newer ring. */
@Serializable data class ReminderAnswer(val answer: Word, val id: String, val revision: Int, val ring: Int) {
    @Serializable enum class Word { @SerialName("done") DONE, @SerialName("later") LATER }

    constructor(answer: Word, to: Reminder) : this(answer, to.id, to.revision, to.ring)
}

/** Ask Life: each line it streams goes to `onLine`, on the connection's thread; the call ends on its answer. */
suspend fun LifeAPI.askLife(request: AskRequest, answerKey: String? = null, onLine: (MainSessionLine) -> Unit = {}): String =
    call("ask_life", wireJson.encodeToJsonElement(request).jsonObject, answerKey) { MainSessionLine.parse(it)?.let(onLine) }

/** Whether Life holds his Done or Later. A call cut off is made once more: the same answer to the same ring is one. */
suspend fun LifeAPI.answerReminder(answer: ReminderAnswer): Boolean {
    val key = UUID.randomUUID().toString()
    suspend fun answered() = try {
        val text = askLife(AskRequest(reminder = answer), key)
        failingAsLifeError { (wireJson.parseToJsonElement(text).jsonObject["done"] as? JsonPrimitive)?.booleanOrNull == true }
    } catch (e: LifeError) {
        if (e.isLost) null else false
    }
    return answered() ?: answered() ?: false
}

/** Sends a reaction on a thread entry and requires explicit `{"done": true}` in the JSON response. */
suspend fun LifeAPI.reactToEntry(entry: Int, emoji: String): Boolean = try {
    val text = askLife(AskRequest(react = AskRequest.Reaction(entry, emoji)))
    failingAsLifeError { (wireJson.parseToJsonElement(text).jsonObject["done"] as? JsonPrimitive)?.booleanOrNull == true }
} catch (_: LifeError) {
    false
}

/** A line the session streams before its answer, as far as this phone draws them. */
sealed interface MainSessionLine {
    /** Where his ask stands before anything thinks: Life has it, or it waits behind his last ask. */
    data class Status(val isQueued: Boolean) : MainSessionLine
    data class Thinking(val entry: Int? = null, val replyEntry: Int? = null) : MainSessionLine
    data class Step(val verb: String, val what: String) : MainSessionLine
    data class Words(val text: String) : MainSessionLine
    /** Life's reaction to the owner's ask as it works (A079). */
    data class Reaction(val emoji: String) : MainSessionLine
    /** An inline biometric confirmation requested mid-answer (`request_owner_face_id`, row A097). */
    data class FaceID(val ref: String, val cardVersion: String) : MainSessionLine
    /** A block Life checked: the words after it are apart from those before. */
    data object Block : MainSessionLine

    companion object {
        fun parse(text: String): MainSessionLine? {
            val o = runCatching { wireJson.parseToJsonElement(text).jsonObject }.getOrNull() ?: return null
            fun field(name: String) = (o[name] as? JsonPrimitive)?.contentOrNull
            return when (field("kind")) {
                "status" -> when (field("state")) {
                    "received" -> Status(isQueued = false)
                    "queued" -> Status(isQueued = true)
                    else -> null
                }
                "thinking" -> Thinking(field("entry")?.toIntOrNull(), field("replyEntry")?.toIntOrNull())
                "step" -> Step(field("verb").orEmpty(), field("what").orEmpty())
                "words" -> field("text")?.let(::Words)
                "reaction" -> field("with")?.takeIf { it.isNotEmpty() }?.let(::Reaction)
                "face_id" -> {
                    val ref = field("ref")?.takeIf { it.isNotEmpty() } ?: return null
                    val version = field("cardVersion")?.takeIf { it.isNotEmpty() } ?: return null
                    FaceID(ref, version)
                }
                "block" -> Block
                else -> null
            }
        }
    }
}

/** One act recorded by the main session door (`MainSessionAct`, `wire/main-session-wire.ts`). */
sealed interface MainSessionAct {
    data class Done(
        val matter: String? = null,
        val savedWords: String? = null,
        val what: String? = null,
        val ref: String? = null,
    ) : MainSessionAct
    data class Agent(val name: String, val told: String) : MainSessionAct
    data class RequestForOwner(val ref: String) : MainSessionAct
    data object Fix : MainSessionAct
    data object Setting : MainSessionAct

    companion object {
        fun parse(obj: kotlinx.serialization.json.JsonObject): MainSessionAct? {
            fun str(name: String) = (obj[name] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            return when (str("kind")) {
                "done" -> Done(str("matter"), str("savedWords"), str("what"), str("ref"))
                "agent" -> {
                    val name = str("agent") ?: return null
                    val told = str("told") ?: return null
                    Agent(name, told)
                }
                "requestForOwner" -> str("requestForOwner")?.let(::RequestForOwner)
                "fix" -> Fix
                "setting" -> Setting
                else -> null
            }
        }
    }
}

/** The ask's end: Life's reply, still working (a replayed key), or why it failed. */
sealed interface AskResult {
    data class Reply(
        val entry: Int,
        val text: String,
        val reaction: String? = null,
        val acts: List<MainSessionAct> = emptyList(),
    ) : AskResult
    data object Working : AskResult
    /** `code` and `action` are the server's words (`AskCode`, `FailureAction`); `entry` null: no turn of Life's holds it. */
    data class Error(val what: String, val entry: Int? = null, val code: String? = null, val action: String? = null) : AskResult

    companion object {
        fun parse(text: String): AskResult {
            val o = runCatching { wireJson.parseToJsonElement(text).jsonObject }.getOrNull() ?: return Error("Life did not say why.")
            fun field(name: String) = (o[name] as? JsonPrimitive)?.contentOrNull
            val entry = field("entry")?.toIntOrNull()
            return when {
                field("kind") == null && entry != null -> Working
                field("kind") == "reply" && entry != null -> {
                    val acts = (o["acts"] as? kotlinx.serialization.json.JsonArray)
                        ?.mapNotNull { (it as? kotlinx.serialization.json.JsonObject)?.let(MainSessionAct::parse) }
                        .orEmpty()
                    Reply(entry, field("text").orEmpty(), field("reaction")?.takeIf { it.isNotEmpty() }, acts)
                }
                else -> Error(field("what") ?: "Life did not say why.", entry, field("code"), field("action"))
            }
        }
    }
}

/** Why an ask failed, by the server's `code`. */
object AskCode {
    const val SERVICE_OFF = "agent_service_off"
    const val SERVICE_UNREACHABLE = "agent_service_unreachable"
    /** Cut while Life worked on it: Continue takes it up, its words never go again. */
    const val INTERRUPTED = "interrupted"
    /** Cut by a provider's limit with no other to turn to: no Continue yet, and no sending it again. */
    const val BLOCKED = "blocked"
}

/** The one next step of a refusal Life classified (`FAILURE_ACTIONS`). */
object FailureAction {
    const val AGENTS_SETTINGS = "open_agents_settings"
    const val AI_ACCOUNTS = "open_ai_accounts"
    const val SIGN_IN = "sign_in_on_computer"
}

/** Removes one saved line (`msg:told-life|…`) via `delete_from_memory`: preview first (`confirm = null`), then delete on its digest. */
suspend fun LifeAPI.removeSavedLine(ref: String, said: String, confirm: String? = null): SavedLineAnswer {
    val args = buildJsonObject {
        putJsonArray("refs") { add(ref) }
        put("said", said)
        confirm?.let { put("confirm", it) }
    }
    val reply = call("delete_from_memory", args, isChange = confirm != null, silenceSeconds = 60)
    return failingAsLifeError { SavedLineAnswer.parse(reply, LifeAPI.json) }
}
