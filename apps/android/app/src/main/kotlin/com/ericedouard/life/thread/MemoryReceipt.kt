package com.ericedouard.life.thread

import com.ericedouard.life.connector.LifeError
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive

/**
 * What one reply confirmed, one row per change in write order (`MemoryReceipt.swift`, row A080).
 * Durable on Life's side (`receiptOf` in `wire/main-session-wire.ts`); null when nothing was confirmed.
 */
@Serializable
data class MemoryReceipt(val rows: List<Row>) {
    val isEmpty: Boolean get() = rows.isEmpty()

    @Serializable
    data class Row(
        val what: String,
        val savedWords: String? = null,
        val ref: String? = null,
    ) {
        val title: String get() = savedWords ?: what
        val detail: String? get() = if (savedWords == null) null else what

        /** Where a tap on this receipt row opens; null means plain text only. */
        val destination: Destination?
            get() = when {
                ref != null && ref.startsWith("ins_") -> Destination.Instruction(ref)
                savedWords != null -> Destination.SavedWords(
                    words = savedWords,
                    ref = ref?.takeIf { it.startsWith("msg:told-life|") },
                )
                ref != null -> Destination.Record(ref)
                else -> null
            }
    }

    sealed interface Destination {
        data class Instruction(val id: String) : Destination
        data class SavedWords(val words: String, val ref: String?) : Destination
        data class Record(val ref: String) : Destination
    }

    companion object {
        const val INLINE_CHANGES_CAP = 3
        const val SAVED_TO_MEMORY = "Saved to memory"

        /** Builds a receipt from `ask_life` reply `acts`; returns null when no confirmed change exists. */
        fun of(acts: List<MainSessionAct>): MemoryReceipt? {
            val rows = acts.mapNotNull { act ->
                if (act !is MainSessionAct.Done) return@mapNotNull null
                val words = act.savedWords?.takeIf { it.isNotEmpty() }
                val said = act.what?.takeIf { it.isNotEmpty() } ?: words?.let { SAVED_TO_MEMORY } ?: return@mapNotNull null
                Row(what = said, savedWords = words, ref = act.ref)
            }
            return if (rows.isEmpty()) null else MemoryReceipt(rows)
        }
    }
}

/** A reaction mark on a thread turn (`ReactionMark.swift`, rows A078 & A079). Never an approval and never `said`. */
enum class Reaction(val raw: String) {
    HANDED_ON("👀"),
    DOWN("👎"),
    UP("👍"),
    DELIGHTED("🤩");

    companion object {
        val rating: List<Reaction> = listOf(DOWN, UP, DELIGHTED)
        fun fromRaw(raw: String?): Reaction? = entries.firstOrNull { it.raw == raw }
    }
}

/** Pure outcome of tapping one reaction emoji on an answer: same emoji removes it locally. */
fun toggleOwnerReaction(current: String?, tapped: String): String? =
    if (current == tapped) null else tapped

/** What goes with one saved line (`SavedLineAnswer.swift`, row A260). `confirm` matches exactly this set. */
@Serializable
data class SavedLinePreview(
    val confirm: String,
    val matters: List<String> = emptyList(),
    val reaches: Reaches = Reaches(),
    val retained: List<Copy> = emptyList(),
    val saidAloud: Boolean = false,
) {
    @Serializable data class Reaches(val cards: List<String> = emptyList(), val todoItems: List<String> = emptyList())
    @Serializable data class Copy(val id: String)

    /** The to-dos that go with it. */
    val todos: Int get() = reaches.todoItems.size

    /** Exact plain confirmation text explaining what goes and what stays. */
    val message: String
        get() {
            val cards = reaches.cards.size
            return listOfNotNull(
                "Life hides this line and the facts it learned from it. History and backups keep copies. Restoring an older backup can bring it back.",
                if (saidAloud) "You said this aloud. The recording stays, so Life can still learn from it." else null,
                when (cards) {
                    0 -> null
                    1 -> "This also withdraws 1 card."
                    else -> "This also withdraws $cards cards."
                },
                goes(matters.size, "matter"),
                goes(todos, "to-do"),
                if (retained.isNotEmpty()) "Your chat or instructions still contain these words." else null,
            ).joinToString("\n")
        }

    companion object {
        const val TITLE = "Remove this from memory?"

        private fun goes(count: Int, what: String): String? = when (count) {
            0 -> null
            1 -> "1 $what goes with it."
            else -> "$count ${what}s go with it."
        }
    }
}

/** Answer from `delete_from_memory` on a saved line (`SavedLineAnswer.swift`). */
sealed interface SavedLineAnswer {
    data class Asks(val preview: SavedLinePreview) : SavedLineAnswer
    /** It is gone, but for [todosLeft] to-dos Life could not take off his list, or could not tell. */
    data class Removed(val todosLeft: Int = 0) : SavedLineAnswer

    companion object {
        /** Said where he removed it, as only he can look (`SavedLineAnswer.leftWords`). */
        fun leftWords(count: Int): String =
            "Removed from memory. ${if (count == 1) "1 to-do" else "$count to-dos"} may still be on your list. Check there."

        fun parse(text: String, json: kotlinx.serialization.json.Json): SavedLineAnswer {
            val obj = json.parseToJsonElement(text) as? JsonObject
                ?: throw IllegalArgumentException("Saved line answer is not an object")
            return when {
                "confirm" in obj -> Asks(json.decodeFromJsonElement<SavedLinePreview>(obj))
                obj["at"]?.jsonPrimitive?.contentOrNull != null -> Removed(obj["todosLeft"]?.jsonPrimitive?.intOrNull ?: 0)
                else -> throw IllegalArgumentException("Unreadable saved line answer")
            }
        }
    }
}

/** State machine for removing one saved line (`SavedLineRemoval.swift`, row A260). */
class SavedLineRemoval(private val call: suspend (confirm: String?) -> SavedLineAnswer) {
    enum class Phase { Open, Reading, Removing, AlreadyRemoved, Removed }

    var phase: Phase = Phase.Open
        private set
    var preview: SavedLinePreview? = null
        private set
    var failure: String? = null
        private set

    /** To-dos that may still be on his list once it is `Removed`. */
    var todosLeft: Int = 0
        private set
    val isBusy: Boolean get() = phase == Phase.Reading || phase == Phase.Removing

    /** Reads what would go with this saved line, once. */
    suspend fun read() {
        if (preview != null) return
        send(confirm = null)
    }

    /** Removes the exact set `shown` described. Returns `true` when the set changed and must be re-confirmed. */
    suspend fun remove(shown: SavedLinePreview): Boolean {
        send(confirm = shown.confirm)
        return phase == Phase.Open && failure == null
    }

    private suspend fun send(confirm: String?) {
        if (phase != Phase.Open) return
        phase = if (confirm == null) Phase.Reading else Phase.Removing
        failure = null
        try {
            when (val answer = call(confirm)) {
                is SavedLineAnswer.Asks -> {
                    preview = answer.preview
                    phase = Phase.Open
                }
                is SavedLineAnswer.Removed -> {
                    todosLeft = answer.todosLeft
                    phase = Phase.Removed
                }
            }
        } catch (e: LifeError) {
            if (e is LifeError.Refused && e.isAlreadyRemoved) {
                // Lost confirm answer followed by retry: this sheet's own removal stands; what became of its to-dos was in that answer.
                if (confirm != null) todosLeft = preview?.todos ?: 0
                phase = if (confirm == null) Phase.AlreadyRemoved else Phase.Removed
            } else {
                failure = e.reason
                phase = Phase.Open
            }
        }
    }
}
