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

/** The tab an ask from Life's thread names, as on the iPhone. */
const val THREAD_TAB = "thread"

/** Where he asked from: the tab, the thing open with its title, which Life reads as context, never his words, and what the
 * thread shows him, by ref, top to bottom (20 at most). */
@Serializable data class AskedFrom(
    val open: String? = null, val tab: String? = null, val title: String? = null, val visible: List<String>? = null,
)

/** What changed on his phone since his last ask, by the server's closed lists (`PHONE_CHANGE_KEYS`, `PHONE_CHANGE_VALUES`):
 * a permission's state or a page he opened. It goes with his next words, as data, never as his words. */
@Serializable data class PhoneChange(val at: WireInstant, val key: String, val value: String)

@Serializable data class PressTurn(val who: String, val text: String)
@Serializable data class PressAsk(val id: String, val at: String, val turns: List<PressTurn>, val isPaused: Boolean? = null)

/** One call to `ask_life` (`MainSessionWire.swift`): his words, his Stop, that he opened the app on the thread, or, with
 * nothing in it, that he is here. */
@Serializable
data class AskRequest(
    /** Answer-block catalog version this app draws; sent on typed asks only (Press and Siri reject extra fields). */
    val catalog: Int? = null,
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
    /** Only with `stop = true`: stops one handed work row by entry and kind. */
    val handed: HandedStop? = null,
    val cancelReason: String? = null,
    val opened: Boolean? = null,
    /** Spoken Hey Life wake identity and closure metadata (`main-session-wire.ts`). */
    val wakeStart: WireInstant? = null,
    val speechStart: WireInstant? = null,
    val byTap: Boolean? = null,
    val closed: Boolean? = null,
    val isPartlyUnconfirmed: Boolean? = null,
    /** His Done or Later on one ring of a reminder, alone. */
    val reminder: ReminderAnswer? = null,
    /** This phone's reminder ringing sync (`PhoneRinging`, `reminder-ringing.ts`), alone. */
    val ringing: PhoneRinging? = null,
    /** His "That was me" on a refused wake, alone: Life learns the voice and runs the request in it, once. */
    val confirmVoice: ConfirmVoice? = null,
    /** His reaction to one of Life's entries, alone (A078). */
    val react: Reaction? = null,
    val press: PressAsk? = null,
) {
    @Serializable data class Reaction(val entry: Int, val with: String)
    @Serializable data class ConfirmVoice(val entry: Int, val start: Double, val end: Double)
    @Serializable data class HandedStop(val entry: Int, val kind: String)
}

/** Life's reply to stopping handed work (`{done, outcome, why}`). */
@Serializable data class HandedStopResult(
    val done: Boolean = false,
    val outcome: String? = null,
    val why: String? = null,
)

/** His Done, Later, Stop or Undo on one ring, matching `main-session-wire.ts`. */
@Serializable data class ReminderAnswer(
    val answer: Word,
    val id: String,
    val revision: Int,
    val ring: Int,
    val at: String? = null,
    val due: String? = null,
    val answeredAt: String? = null,
    val minutes: Int? = null,
) {
    @Serializable enum class Word {
        @SerialName("done") DONE,
        @SerialName("later") LATER,
        @SerialName("stop") STOP,
        @SerialName("undo") UNDO,
    }

    constructor(
        answer: Word,
        to: Reminder,
        at: String? = null,
        due: String? = null,
        answeredAt: String? = null,
    ) : this(answer, to.id, to.revision, to.ring, at = at, due = due, answeredAt = answeredAt)
}

/** Life's reply to a reminder tap (`{done, why, reminder}`). */
@Serializable data class ReminderAnswered(
    val done: Boolean = false,
    val why: String? = null,
    val reminder: Reminder? = null,
)

/** One ring Life asks this phone to schedule locally (`PhoneRing`, `reminder-ringing.ts`). */
@Serializable data class PhoneRing(
    val at: String,
    val due: String,
    val id: String,
    val pushId: String,
    val title: String,
    val line: String? = null,
    val repeat: Repeat? = null,
    val revision: Int,
    val ring: Int,
    /** Wall-clock local time (`2026-11-19T09:00`), Gregorian, no timezone. */
    val wall: String? = null,
    /** True when the reminder should ring as an alarm through silent mode. */
    val alarm: Boolean? = null,
    /** What it plays; null: his choice for reminders. */
    val sound: String? = null,
) {
    @Serializable enum class Repeat {
        @SerialName("day") DAY,
        @SerialName("minute") MINUTE,
    }

    /** The same reminder once more, at `at`: set locally for an offline Later before Life hears it. */
    fun later(at: String): PhoneRing = copy(at = at, due = at, repeat = null, wall = null)
}

/** Life's reply to `ringing`: the rings to schedule locally and the reminder ids removed. */
@Serializable data class PhoneRings(
    val plan: List<PhoneRing> = emptyList(),
    val gone: List<String> = emptyList(),
)

/** A ring this phone holds with an **exact** alarm, so Life skips pushing a duplicate for it. */
@Serializable data class HeldRing(
    val at: String,
    val id: String,
    val revision: Int,
    val repeat: Boolean? = null,
    val wall: String? = null,
    val alarm: Boolean? = null,
) {
    constructor(ring: PhoneRing, asAlarm: Boolean = false) : this(
        at = ring.at,
        id = ring.id,
        revision = ring.revision,
        repeat = if (ring.repeat == null) null else true,
        wall = ring.wall,
        alarm = if (asAlarm) true else null,
    )
}

/** Phone's ringing report sent to `ask_life` (`ringing`). */
@Serializable data class PhoneRinging(
    val isAllowed: Boolean,
    val held: List<HeldRing>? = null,
    val pushToken: String? = null,
    val isAlarmRefused: Boolean? = null,
)

/** Ask Life: each line it streams goes to `onLine`, on the connection's thread; the call ends on its answer. */
suspend fun LifeAPI.askLife(request: AskRequest, answerKey: String? = null, onLine: (MainSessionLine) -> Unit = {}): String =
    call("ask_life", wireJson.encodeToJsonElement(request).jsonObject, answerKey) { MainSessionLine.parse(it)?.let(onLine) }

/** Whether Life holds his Done or Later. A call cut off is made once more: the same answer to the same ring is one. */
suspend fun LifeAPI.answerReminder(answer: ReminderAnswer): Boolean =
    runCatching { answerReminderResult(answer).done }.getOrDefault(false)

/** Sends a reminder answer with a stable key across one retry and returns Life's full reply. */
suspend fun LifeAPI.answerReminderResult(answer: ReminderAnswer): ReminderAnswered {
    val key = UUID.randomUUID().toString()
    suspend fun attempt(): ReminderAnswered? = try {
        val text = askLife(AskRequest(reminder = answer), key)
        failingAsLifeError { wireJson.decodeFromString<ReminderAnswered>(text) }
    } catch (e: LifeError) {
        if (e.isLost) null else throw e
    }
    return attempt() ?: attempt() ?: throw LifeError.TimedOut
}

/** Syncs this phone's ringing state with Life (`ask_life.ringing`). */
suspend fun LifeAPI.ringing(request: PhoneRinging): PhoneRings {
    val text = askLife(AskRequest(ringing = request))
    return failingAsLifeError { wireJson.decodeFromString<PhoneRings>(text) }
}

/** "That was me" on a refused wake: whether Life took it. Safe to repeat. */
suspend fun LifeAPI.confirmVoice(entry: Int, start: Double, end: Double): Boolean {
    val text = askLife(AskRequest(confirmVoice = AskRequest.ConfirmVoice(entry, start, end)))
    return failingAsLifeError { (wireJson.parseToJsonElement(text).jsonObject["state"] as? JsonPrimitive)?.contentOrNull == "added" }
}

/** Sends a reaction on a thread entry and requires explicit `{"done": true}` in the JSON response. */
suspend fun LifeAPI.reactToEntry(entry: Int, emoji: String): Boolean = try {
    val text = askLife(AskRequest(react = AskRequest.Reaction(entry, emoji)))
    failingAsLifeError { (wireJson.parseToJsonElement(text).jsonObject["done"] as? JsonPrimitive)?.booleanOrNull == true }
} catch (_: LifeError) {
    false
}

/** Stops one under-way handed work row by entry and kind (`ask_life` `stop` + `handed`). */
suspend fun LifeAPI.stopHandedWork(entry: Int, kind: String): HandedStopResult {
    val text = askLife(AskRequest(stop = true, handed = AskRequest.HandedStop(entry, kind)))
    return failingAsLifeError { wireJson.decodeFromString<HandedStopResult>(text) }
}

/** A line the session streams before its answer, as far as this phone draws them. */
sealed interface MainSessionLine {
    /** Where his ask stands before anything thinks: Life has it, or it waits behind his last ask. */
    data class Status(val isQueued: Boolean) : MainSessionLine
    data class Thinking(val entry: Int? = null) : MainSessionLine
    data class Compacting(val active: Boolean) : MainSessionLine
    data class Step(val verb: String, val what: String) : MainSessionLine
    data class Words(val text: String) : MainSessionLine
    /** Life's reaction to the owner's ask as it works (A079). */
    data class Reaction(val emoji: String) : MainSessionLine
    /** An inline biometric confirmation requested mid-answer (`request_owner_face_id`, row A097). */
    data class FaceID(val ref: String, val cardVersion: String) : MainSessionLine
    /** A block being made while the answer streams (row A044). */
    data class BlockLoading(val type: String) : MainSessionLine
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
                "thinking" -> Thinking(field("entry")?.toIntOrNull())
                "compacting" -> (o["active"] as? JsonPrimitive)?.booleanOrNull?.let(::Compacting)
                "step" -> Step(field("verb").orEmpty(), field("what").orEmpty())
                "words" -> field("text")?.let(::Words)
                "reaction" -> field("with")?.takeIf { it.isNotEmpty() }?.let(::Reaction)
                "face_id" -> {
                    val ref = field("ref")?.takeIf { it.isNotEmpty() } ?: return null
                    val version = field("cardVersion")?.takeIf { it.isNotEmpty() } ?: return null
                    FaceID(ref, version)
                }
                "block_loading" -> field("type")?.takeIf { it.isNotEmpty() }?.let(::BlockLoading)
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
    data object LiveVoice : MainSessionAct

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
                "liveVoice" -> LiveVoice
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
        val replyEntry: Int? = null,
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
                    Reply(entry, field("text").orEmpty(), field("reaction")?.takeIf { it.isNotEmpty() }, acts, field("replyEntry")?.toIntOrNull())
                }
                else -> Error(field("what") ?: "Life did not say why.", entry, field("code"), field("action"))
            }
        }
    }
}

/** What Life answered to a Stop: it is done, or its ask had already ended. */
internal class StopReply(val isDone: Boolean, val hasEnded: Boolean)

/** Asks Life for a Stop. Null: Life could not be asked, or its answer is none (its agent service is down), so the Stop is
 * still owed. */
internal suspend fun LifeAPI.askStop(request: AskRequest, key: String? = null): StopReply? {
    val answer = try { askLife(request, key) } catch (_: LifeError) { return null }
    val o = runCatching { wireJson.parseToJsonElement(answer).jsonObject }.getOrNull() ?: return null
    // Only a question's key is asked with again, so only its Stop says when. A computer from before that field refuses it.
    if (key != null && request.wroteAt != null && (o["what"] as? JsonPrimitive)?.contentOrNull?.endsWith("refused: 400") == true) {
        return askStop(request.copy(wroteAt = null), key)
    }
    val done = (o["done"] as? JsonPrimitive)?.booleanOrNull ?: return null
    return StopReply(done, (o["ended"] as? JsonPrimitive)?.booleanOrNull == true)
}

/** The line of an ask his Stop ended, as Life keeps it. */
internal const val LIFE_STOPPED = "You stopped this."

/** Why an ask failed, by the server's `code`. */
object AskCode {
    const val SERVICE_OFF = "agent_service_off"
    const val SERVICE_UNREACHABLE = "agent_service_unreachable"
    /** Cut while Life worked on it: Continue takes it up, its words never go again. */
    const val INTERRUPTED = "interrupted"
    /** Cut by a provider's limit with no other to turn to: no Continue yet, and no sending it again. */
    const val BLOCKED = "blocked"
    /** Wake-word ask dismissed quietly by fast intent screening (spoken cancel or no request). */
    const val WAKE_DISMISSED = "wake_dismissed"
}

/** The one next step of a refusal Life classified (`FAILURE_ACTIONS`). */
object FailureAction {
    const val AGENTS_SETTINGS = "open_agents_settings"
    const val AI_ACCOUNTS = "open_ai_accounts"
    /** No AI was ever set up for Ask Life. Never a pause, an outage or a sign-out. */
    const val SET_UP_AI = "set_up_ai"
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
    if (confirm != null) onMemoryDeleted()
    return failingAsLifeError { SavedLineAnswer.parse(reply, LifeAPI.json) }
}
