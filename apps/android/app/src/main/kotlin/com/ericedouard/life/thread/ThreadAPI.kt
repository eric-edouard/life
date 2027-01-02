package com.ericedouard.life.thread

import com.ericedouard.life.connector.AskedFrom

import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.CardsSnapshot
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.WireInstant
import com.ericedouard.life.answers.WireWord
import com.ericedouard.life.answers.WireWordReader
import com.ericedouard.life.answers.isBrokenSetup
import com.ericedouard.life.answers.orNull
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.voice.VoiceTurn
import java.time.Instant
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.settings.lives.PeerDirect
import com.ericedouard.life.connector.failingAsLifeError

/** A page of his thread as Life wrote it, for a phone that keeps it: the newest, or the one before `before`,
 * or the single exchange matched by a push's opaque `pushId`. */
suspend fun LifeAPI.readLifeConversationText(
    before: HistoryCursor? = null,
    pushId: String? = null,
    includeHidden: Boolean = false,
): String =
    call("read_life_conversation", buildJsonObject {
        before?.let { put("before", it.before) }
        before?.beforeId?.let { put("beforeId", it) }
        pushId?.let { put("pushId", it) }
        if (includeHidden) put("includeHidden", true)
    })

/** The newest page of his thread. */
suspend fun LifeAPI.readLifeConversation(includeHidden: Boolean = false): ThreadPage =
    LifeAPI.parseThread(readLifeConversationText(includeHidden = includeHidden))

/** The exchange a thread push's opaque `pushId` names (including `#5207` `told_now` entries). */
suspend fun LifeAPI.readLifeConversation(pushId: String): ThreadPage =
    LifeAPI.parseThread(readLifeConversationText(pushId = pushId))

fun LifeAPI.Companion.parseThread(text: String): ThreadPage = failingAsLifeError {
    val root = wireJson.parseToJsonElement(text).jsonObject
    // Without its list it is no page: damaged, never an empty thread.
    val items = requireNotNull(root["items"]).jsonArray.filterIsInstance<JsonObject>()
    fun of(kind: String) = items.filter { (it["kind"] as? JsonPrimitive)?.contentOrNull == kind }
    ThreadPage(
        // An entry in a form this app does not know is left out, never a failed page.
        entries = of("entry").mapNotNull { runCatching { wireJson.decodeFromJsonElement<WireEntry>(it) }.getOrNull() },
        cards = of("ask").mapNotNull { runCatching { RequestThreadItem.of(it) }.getOrNull() },
        earlier = root.orNull<HistoryCursor>("nextEntries") ?: root.orNull<String>("earlier")?.let { HistoryCursor(it) },
        deleted = root.orNull<List<DeletedEntry>>("deleted").orEmpty(),
        suggestion = root.orNull("promptSuggestion"),
        openQuestions = root.orNull<Set<Int>>("openQuestions").orEmpty(),
        setupTurnedOff = root.orNull<Set<String>>("setupTurnedOff").orEmpty(),
        matchedEntryId = root.orNull("matchedEntryId"),
        mainSession = root.orNull("mainSession"),
    )
}

/** Main session snapshot carried on the first page of `read_life_conversation` (`MainSessionStatus`, #5398). */
@Serializable data class MainSessionStatus(
    val provider: String? = null,
    val providerName: String? = null,
    val model: String? = null,
    val effort: String? = null,
    val compacting: Boolean = false,
    val working: Boolean = false,
    val context: ContextUsage? = null,
    val cache: CacheStatus? = null,
    val pendingSwitch: SwitchState? = null,
) {
    @Serializable data class ContextUsage(
        val usedTokens: Int,
        val maxTokens: Int? = null,
        val autoCompactThreshold: Int? = null,
    )

    @Serializable(with = CacheState.Reader::class)
    enum class CacheState(override val wire: String) : WireWord {
        WARM("warm"), EXPIRING("expiring"), EXPIRED("expired"),
        LIKELY_WARM("likely_warm"), LIKELY_COLD("likely_cold"),
        UNCERTAIN("uncertain"), WORKING("working"), FRESH("fresh"),
        SWITCHING("switching"), NEW("new"), OFFLINE("offline"),
        UPDATING("updating"), MULTIPLE("multiple"), UNKNOWN("unknown");

        object Reader : WireWordReader<CacheState>("MainSessionStatus.CacheState", entries, UNKNOWN)
    }

    @Serializable data class CacheStatus(
        val state: CacheState = CacheState.UNKNOWN,
        val expiresAt: WireInstant? = null,
        val ttlMs: Int? = null,
        val completedAt: WireInstant? = null,
        val forecast: List<Estimate>? = null,
        val cachedPercent: Int? = null,
    ) {
        @Serializable data class Estimate(val minute: Int, val state: CacheState = CacheState.UNKNOWN)
    }

    @Serializable data class SwitchState(val status: String? = null, val target: String, val reason: String)
}

/** One page of `read_life_conversation`: his thread's entries and the cards Life asks him, the newest with every open one. */
data class ThreadPage(
    val entries: List<WireEntry>,
    override val cards: List<RequestThreadItem> = emptyList(),
    /** Where the page before this one starts; null: nothing is older. */
    val earlier: HistoryCursor? = null,
    val deleted: List<DeletedEntry> = emptyList(),
    val suggestion: PromptSuggestion? = null,
    /** The entries whose question he can still tap, on whatever page they are. */
    val openQuestions: Set<Int> = emptySet(),
    /** Setup fix refs that ended because he switched them off: the top line leaves quietly without saying "Working again". */
    val setupTurnedOff: Set<String> = emptySet(),
    /** Set when queried by `pushId`: the exact `thread_entry.id` matched by that push (`told_now` included). */
    val matchedEntryId: Int? = null,
    /** Main session status snapshot on the first page (`#5398`). */
    val mainSession: MainSessionStatus? = null,
) : CardsSnapshot {
    private val byRef = cards.associateBy { it.ref }
    private val remainderByParent = cards.mapNotNull { c -> (c.card ?: c.asked)?.remainderOf?.let { it to c.ref } }.toMap()

    override fun card(ref: String): RequestThreadItem? = byRef[ref]

    fun remainderChild(ref: String): String? = remainderByParent[ref]

    fun latestRef(ref: String): String = RequestThreadItem.latestRef(ref, ::card, ::remainderChild)

    fun remainderChain(ref: String): com.ericedouard.life.answers.RemainderChain? =
        card(ref)?.let { com.ericedouard.life.answers.RemainderChain.of(it, ::card) }

    /** Overlays local remainder pairs synthesized between a partial stop and the host's refresh. */
    fun withLocalRemainders(local: Map<String, Pair<RequestThreadItem, RequestThreadItem>>): ThreadPage {
        val pending = local.filterValues { (_, rem) -> rem.ref !in byRef }
        if (pending.isEmpty()) return this
        val replaced = pending.mapValues { it.value.first }
        val updated = (cards + pending.values.map { it.second }).map { replaced[it.ref] ?: it }
        return copy(cards = updated)
    }

    /** What waits on him right now, still answerable: the badge's count, never every open card. */
    val waiting: List<RequestThreadItem> get() = cards.filter { it.isAnswerable && it.card?.isWaitingOnOwner == true }

    /** What Life needs and can't do without him, put off or not: only its fix takes it away. */
    val brokenSetup: List<RequestForOwner> get() = cards.mapNotNull { it.card }.filter { it.isBrokenSetup }
}

@Serializable data class HistoryCursor(val before: String, val beforeId: Int? = null)

/** What he deleted: gone here too, by its number or by the key of the ask it was. */
@Serializable data class DeletedEntry(val id: Int, val askKey: String? = null)

/** What he may want to say after the answer of entry `entry`. */
@Serializable data class PromptSuggestion(val entry: Int, val text: String)

/** What he said to a live voice and it answered without asking Life (`voice_exchange`). */
@Serializable data class VoiceExchange(val heard: String)

/** One exchange in Life's record: his words and Life's answer to them (`answer` null while Life is on it). With no words
 * of his, what came later: on his ask `follows`, or a notice of Life's own when that is null too. */
@Serializable
data class WireEntry(
    val id: Int,
    val at: WireInstant,
    val timeZone: String? = null,
    val words: String? = null,
    val files: List<ThreadFile> = emptyList(),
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
    /** Life could not tell that his voice said it, as its ledger holds it. An older Life never says so. */
    val isVoiceUnverified: Boolean = false,
    /** Life posted it to be told without a sound, whichever way this phone learns of it. */
    val isSoundless: Boolean = false,
    /** What the notification of this answer plays; null: his choice for answers. */
    val sound: String? = null,
    val handed: List<Handed> = emptyList(),
    val progress: Progress? = null,
    val pressId: String? = null,
    val isPendantPaused: Boolean = false,
    val markedWakeEnd: String? = null,
    val spoken: Spoken? = null,
    val wakeStart: WireInstant? = null,
    /** The reminder this entry rings. */
    val reminder: Reminder? = null,
    /** Reminder rows named by this answer (set, waiting, skipped, done). */
    val reminders: List<Reminder> = emptyList(),
    /** Durable receipt of confirmed writes on this entry (`MemoryReceipt`, row A080). */
    val memoryReceipt: MemoryReceipt? = null,
    /** What his words were about: the header over them in his bubble. */
    val about: About? = null,
    /** Structured metadata for a direct peer answer (`peer_direct`). */
    val peerDirect: PeerDirect? = null,
    /** Structured metadata for an exchange the live voice answered without asking Life (`voice_exchange`). */
    val voiceExchange: VoiceExchange? = null,
    /** Structured metadata for a computer update announcement (`host_update:<target>`). */
    val hostUpdate: HostUpdateNotice? = null,
    /** Both sides' reactions on this exchange (`by`: `"owner"` or `"life"`, rows A078 & A079). */
    val reactions: List<Reaction> = emptyList(),
    /** True when tapping this answer's notification (while under a minute old) starts live voice with greets=1. */
    val startsLiveVoice: Boolean = false,
) {
    val isSettled: Boolean get() = (answeredAt != null || answer != null || error != null) &&
        (pressId == null || (handed.none { it.running } && (replyEntry == null || !answer.isNullOrEmpty() || error != null)))

    /** Last reaction given by Life (`"life"`), if any. */
    val lifeReaction: String? get() = reactions.lastOrNull { it.by == "life" }?.with?.takeIf { it.isNotEmpty() }

    /** Last reaction given by the owner (`"owner"`), if any. */
    val ownerReaction: String? get() = reactions.lastOrNull { it.by == "owner" }?.with?.takeIf { it.isNotEmpty() }

    @Serializable data class Reaction(val by: String, val with: String, val at: WireInstant? = null)

    /** What his words were about (glossary, "reply header"): what it is, its state in Life's words, and what opens it. None
     * for a plain ask, or once he deleted or hid it. */
    @Serializable data class About(val kind: String, val line: String, val ref: String, val title: String) {
        /** His own words, without the title the header shows. */
        fun own(words: String): String = if (words == "About $title") "" else words.removePrefix("About $title: ")

        companion object {
            /** The header this phone draws from his tap on, until Life's record says how it stands. */
            fun of(screen: AskedFrom?, card: (String) -> RequestThreadItem?): About? {
                val (ref, title) = (screen?.open ?: return null) to (screen.title ?: return null)
                val item = card(ref)
                val draft = item?.draft
                val (kind, line) = when {
                    ref.startsWith("matter_") -> "matter" to "Matter"
                    ref.startsWith("person:") -> "person" to "Person"
                    draft == null -> "request" to "Request"
                    draft.isMail -> "mail" to "Draft mail"
                    else -> "message" to "Draft message"
                }
                return About(kind, item?.replyLine ?: line, ref, title)
            }
        }
    }

    @Serializable data class HostUpdateNotice(val target: String)

    /** The last step Life took on an ask still running. */
    @Serializable data class Progress(val verb: String, val what: String, val at: WireInstant? = null)

    /** Said to the pendant: the whole capture is in `words`, its opening and optional voice-refusal turn ref here. */
    @Serializable data class Spoken(val opening: String? = null, val turn: VoiceTurn? = null)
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
    /** When he answered Done or Later (sent back with Undo so a newer answer is never undone). */
    val answeredAt: WireInstant? = null,
    /** The time the ring was for. */
    val due: WireInstant? = null,
    /** True when the ring fired late. */
    val late: Boolean? = null,
    /** One useful fact shown under the title. */
    val line: String? = null,
    /** Next scheduled fire time for a waiting/set reminder. */
    val next: WireInstant? = null,
    /** `#5247`: why Life skipped ringing this reminder on proof it was already done. */
    val skipped: String? = null,
    /** What its ring plays; null: his choice for reminders. */
    val sound: String? = null,
    /** True when the newest change or answer can be undone. */
    val undo: Boolean? = null,
    /** Unanswered past this, it no longer matters and leaves the thread. */
    val until: WireInstant? = null,
    /** Human-readable repeat schedule (e.g. `"Weekdays at {10:00}"`). */
    val `when`: String? = null,
) {
    /** `OVER`: stopped, or its time was changed: this ring takes no answer. */
    @Serializable(with = State.Reader::class)
    enum class State(override val wire: String) : WireWord {
        WAITING("waiting"), DONE("done"), LATER("later"), STOPPED("stopped"), SET("set"), OVER("over"), UNKNOWN("unknown");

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
    /** Server-projected plain title (matter title, agent name, quiet line, or owner's words). */
    @SerialName("title") val subject: String? = null,
    /** The matter it works on: the page its row opens. */
    val matter: String? = null,
    val matterStatus: String? = null,
    val activity: String? = null,
    /** Plain outcome line when stopped by the owner (e.g. `"Stopped, nothing booked"`). */
    val outcome: String? = null,
    /** Whether the assignment paused with an explicit wait. */
    val waiting: Boolean = false,
    /** Next scheduled check instant for an explicit wait. */
    val waitUntil: WireInstant? = null,
    val since: WireInstant? = null,
    /** How long Life thinks it takes in all. */
    val estimateMs: Long? = null,
) {
    /** What is being done: its matter/agent title or live step, else its kind's, never his ask again. */
    val title: String
        get() = if (!running) subject?.trim()?.ifEmpty { null } ?: doing?.trim()?.ifEmpty { null } ?: when (kind) {
            "booking" -> "Booking"
            "lookup" -> "Lookup"
            "research" -> "Research"
            "reply" -> "Reply"
            "redraft" -> "Redraft"
            "project" -> "Project"
            else -> "Follow-up"
        } else doing?.trim()?.ifEmpty { null } ?: subject?.trim()?.ifEmpty { null } ?: when (kind) {
            "booking" -> "Booking it"
            "lookup" -> "Looking it up"
            "research" -> "Researching it"
            "reply" -> "Writing the reply"
            "redraft" -> "Redrafting the message"
            "project" -> "Working on the project"
            else -> "Working on it"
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
        get() = standing(Instant.now(), java.time.ZoneId.systemDefault())

    fun standing(now: Instant, zone: java.time.ZoneId): String? {
        if (running) return "Under way"
        if (activity == "stopped") return outcome?.trim()?.ifEmpty { null } ?: "Stopped"
        if (activity == "reported") return null
        if (activity == "failed") return "Agent run failed"
        val status = matterStatus?.trim()?.ifEmpty { null }
        if (status in setOf("done", "closed", "settled")) return "Matter closed"
        if (status == "stuck") return "Needs attention"
        waitLine(now, zone)?.let { return it }
        return when (status) {
            null -> if (activity == "unknown") "Outcome unknown" else "Starting soon"
            "waiting_on_someone" -> "Waiting on someone"
            "closing" -> "Wrapping up"
            "moving" -> "Starting soon"
            "dormant" -> "Quiet"
            else -> status.replace('_', ' ').replaceFirstChar(Char::uppercase)
        }
    }

    /** True for ephemeral work with no Matter while running or queued to start (renders as shimmering text). */
    fun isInlineThinking(now: Instant, zone: java.time.ZoneId): Boolean {
        if (matter != null) return false
        if (running) return true
        if (activity in setOf("stopped", "reported", "failed", "unknown")) return false
        if (waitLine(now, zone) != null) return false
        val status = matterStatus?.trim()?.ifEmpty { null }
        return status == null || status == "moving"
    }

    private fun waitLine(now: Instant, zone: java.time.ZoneId): String? {
        val check = waitUntil?.takeIf { it.isAfter(now) }?.let { nextCheckText(it, now, zone) }
        return check ?: if (waiting) "Waiting" else null
    }

    private fun nextCheckText(until: Instant, now: Instant, zone: java.time.ZoneId): String {
        val target = until.atZone(zone)
        val today = now.atZone(zone).toLocalDate()
        val time = target.format(java.time.format.DateTimeFormatter.ofLocalizedTime(java.time.format.FormatStyle.SHORT))
        return when (target.toLocalDate()) {
            today -> "Next check $time"
            today.plusDays(1) -> "Next check tomorrow $time"
            else -> {
                val day = target.format(java.time.format.DateTimeFormatter.ofPattern("EEE"))
                "Next check $day $time"
            }
        }
    }
}

/** A steered press has no answer text of its own. Its ongoing notification ends with the shared reply. */
internal fun WireEntry.withPressAnswer(entries: List<WireEntry>): WireEntry {
    if (pressId == null || replyEntry == null || !answer.isNullOrEmpty() || error != null) return this
    val shared = entries.firstOrNull { it.id == replyEntry } ?: return this
    return copy(replyEntry = null, answer = shared.answer, answeredAt = shared.answeredAt,
        error = shared.error, handed = handed + shared.handed)
}
