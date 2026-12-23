package com.ericedouard.life.connector

import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.WireInstant
import com.ericedouard.life.answers.WireWord
import com.ericedouard.life.answers.WireWordReader
import com.ericedouard.life.answers.orNull
import com.ericedouard.life.answers.wireJson
import java.time.Instant
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

/** A page of his thread as Life wrote it, for a phone that keeps it: the newest, or the one before `before`. */
suspend fun LifeAPI.readLifeConversationText(before: HistoryCursor? = null): String =
    call("read_life_conversation", buildJsonObject {
        before?.let { put("before", it.before) }
        before?.beforeId?.let { put("beforeId", it) }
    })

/** The newest page of his thread. */
suspend fun LifeAPI.readLifeConversation(): ThreadPage = LifeAPI.parseThread(readLifeConversationText())

fun LifeAPI.Companion.parseThread(text: String): ThreadPage = failingAsLifeError {
    val root = wireJson.parseToJsonElement(text).jsonObject
    val items = (root["items"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
    fun of(kind: String) = items.filter { (it["kind"] as? JsonPrimitive)?.contentOrNull == kind }
    val opening = root["opening"] as? JsonObject
    ThreadPage(
        // An entry in a form this app does not know is left out, never a failed page.
        entries = of("entry").mapNotNull { runCatching { wireJson.decodeFromJsonElement<WireEntry>(it) }.getOrNull() },
        cards = of("ask").mapNotNull { runCatching { RequestThreadItem.of(it) }.getOrNull() },
        // It counts what waits on him: one this app cannot read fails the page, never says nothing waits.
        opening = opening?.let { wireJson.decodeFromJsonElement<Opening>(it) },
        // The cards the opening names that this page does not reach.
        further = (opening?.get("asks") as? JsonArray).orEmpty().mapNotNull { (it as? JsonObject)?.let(RequestThreadItem::of) },
        earlier = root.orNull<HistoryCursor>("nextEntries") ?: root.orNull<String>("earlier")?.let { HistoryCursor(it) },
        deleted = root.orNull<List<DeletedEntry>>("deleted").orEmpty(),
        suggestion = root.orNull("promptSuggestion"),
    )
}

/** One page of `read_life_conversation`: his thread's entries and the cards Life asks him. */
data class ThreadPage(
    val entries: List<WireEntry>,
    val cards: List<RequestThreadItem> = emptyList(),
    val opening: Opening? = null,
    private val further: List<RequestThreadItem> = emptyList(),
    /** Where the page before this one starts; null: nothing is older. */
    val earlier: HistoryCursor? = null,
    val deleted: List<DeletedEntry> = emptyList(),
    val suggestion: PromptSuggestion? = null,
) {
    private val byRef = (further + cards).associateBy { it.ref }

    /** Every card it holds, those only the opening names too. */
    val everyCard: Collection<RequestThreadItem> get() = byRef.values

    fun card(ref: String): RequestThreadItem? = byRef[ref]

    /** What waits on him right now, still answerable: Inbox's count, never every open card. */
    val waiting: List<RequestThreadItem>
        get() = opening?.parts?.firstOrNull { it.part == "now" }?.refs.orEmpty().mapNotNull(::card).filter { it.isAnswerable }
}

@Serializable data class HistoryCursor(val before: String, val beforeId: Int? = null)

/** What he deleted: gone here too, by its number or by the key of the ask it was. */
@Serializable data class DeletedEntry(val id: Int, val askKey: String? = null)

/** What he may want to say after the answer of entry `entry`. */
@Serializable data class PromptSuggestion(val entry: Int, val text: String)

@Serializable data class Opening(val greeting: String = "", val subtitle: String? = null, val parts: List<Part> = emptyList()) {
    /** What waits on him, by kind (`now`, `questions`, `done`), Life's order. */
    @Serializable data class Part(val part: String = "", val refs: List<String> = emptyList(), val says: String = "")
}

/** One exchange in Life's record: his words and Life's answer to them (`answer` null while Life is on it). With no words
 * of his, what came later: on his ask `follows`, or a notice of Life's own when that is null too. */
@Serializable
data class WireEntry(
    val id: Int,
    val at: WireInstant,
    val timeZone: String? = null,
    val words: String? = null,
    val answer: String? = null,
    val answeredAt: WireInstant? = null,
    val error: String? = null,
    val follows: Int? = null,
    /** The earlier entry whose answer answers this one too. */
    val replyEntry: Int? = null,
    /** The key of the ask it was, when an app sent it. */
    val askKey: String? = null,
    val canContinue: Boolean = false,
    val isBlocked: Boolean = false,
    val failureAction: String? = null,
    val handed: List<Handed> = emptyList(),
    val progress: Progress? = null,
    val spoken: Spoken? = null,
    val wakeStart: WireInstant? = null,
    /** The reminder this entry rings. */
    val reminder: Reminder? = null,
) {
    val isSettled: Boolean get() = answeredAt != null || answer != null || error != null

    /** The last step Life took on an ask still running. */
    @Serializable data class Progress(val verb: String, val what: String, val at: WireInstant? = null)

    /** Said to the pendant: the whole capture is in `words`, its opening here when Life knows it. */
    @Serializable data class Spoken(val opening: String? = null)
}

/** One ring of a reminder he asked for (`reminderRingsByEntry`, `agent-service-reads/reminder-reads.ts`). */
@Serializable data class Reminder(
    val id: String,
    val revision: Int,
    val ring: Int,
    val state: State = State.UNKNOWN,
    val title: String,
    /** When it rings again after his Later. */
    val again: WireInstant? = null,
    /** Unanswered past this, it no longer matters and leaves the thread. */
    val until: WireInstant? = null,
) {
    /** `OVER`: stopped, or its time was changed: this ring takes no answer. */
    @Serializable(with = State.Reader::class)
    enum class State(override val wire: String) : WireWord {
        WAITING("waiting"), DONE("done"), LATER("later"), OVER("over"), UNKNOWN("unknown");

        object Reader : WireWordReader<State>("Reminder.State", entries, UNKNOWN)
    }

    fun isOver(now: Instant): Boolean = state == State.WAITING && until != null && until <= now
}

/** Work an agent took over from an entry. */
@Serializable
data class Handed(
    val kind: String = "",
    val running: Boolean = false,
    /** What its agent says it does now. */
    val doing: String? = null,
    /** The matter it works on: the page its row opens. */
    val matter: String? = null,
    val matterStatus: String? = null,
    val activity: String? = null,
    val since: WireInstant? = null,
    /** How long Life thinks it takes in all. */
    val estimateMs: Long? = null,
) {
    /** What is being done: its agent's words, else its kind's, never his ask again. */
    val title: String
        get() = if (!running) when (kind) {
            "booking" -> "Booking"
            "lookup" -> "Lookup"
            "research" -> "Research"
            "reply" -> "Reply"
            "redraft" -> "Redraft"
            "project" -> "Project"
            else -> "Agent task"
        } else doing?.trim()?.ifEmpty { null } ?: when (kind) {
            "booking" -> "Booking it"
            "lookup" -> "Looking it up"
            "research" -> "Researching it"
            "reply" -> "Writing the reply"
            "redraft" -> "Redrafting the message"
            "project" -> "Working on the project"
            else -> "An agent is on it"
        }

    /** How far along it is and what is left, by Life's estimate: never done before Life says so, never under a minute. */
    fun left(now: Instant): Left? {
        if (!running || since == null || estimateMs == null || estimateMs <= 0) return null
        val leftMs = estimateMs - (now.toEpochMilli() - since.toEpochMilli())
        val minutes = (maxOf(leftMs, 60_000) + 59_999) / 60_000
        val done = (1 - leftMs.toFloat() / estimateMs).coerceIn(0f, 0.9f)
        return Left(done, if (done < 0.1f) "About $minutes min" else "About $minutes min left")
    }

    data class Left(val done: Float, val words: String)

    /** Where it stands, in a few words; null: its outcome came as a reply of its own, and it has no row. */
    val standing: String?
        get() = when {
            running -> "Under way"
            activity == "reported" -> null
            activity == "failed" -> "Agent run failed"
            else -> when (val status = matterStatus?.trim()?.ifEmpty { null }) {
                null -> if (activity == "unknown") "Outcome unknown" else "Assigned"
                "waiting_on_someone" -> "Waiting on someone"
                "done", "closed", "settled" -> "Matter closed"
                "closing" -> "Wrapping up"
                "stuck" -> "Needs attention"
                "moving" -> "Assigned"
                "dormant" -> "Quiet"
                else -> status.replace('_', ' ').replaceFirstChar(Char::uppercase)
            }
        }
}
