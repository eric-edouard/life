package com.ericedouard.life.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.changeAutomation
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** The four settings an automation level is made of, as Life holds them or as a level would set them. */
data class AutomationParts(val works: Boolean, val onlyWhenAsked: Boolean, val drafts: Boolean, val addsTodos: Boolean) {
    /** One made-up task: what each of the two does, `share` being Life's part of it. */
    data class Example(val task: String, val life: String?, val you: String?, val share: Float)

    /** The parts in one sentence, for Custom. */
    val sentence: String
        get() {
            if (!works) return "Automatic work is off."
            val starts = if (onlyWhenAsked) "Works only when asked" else "Works by itself"
            val replies = if (drafts) "drafts replies" else "drafts no replies"
            val todos = if (addsTodos) "adds to-dos" else if (onlyWhenAsked) "adds no to-dos" else "suggests to-dos"
            return "$starts, $replies, $todos."
        }

    /** Three made-up tasks and who does what of each, always labelled Example. Off, nothing in Life drafts or adds,
     * whatever the other switches say. */
    val examples: List<Example>
        get() {
            val starts = works && !onlyWhenAsked
            return listOf(
                if (works && drafts) Example("Answer Robin about Friday", "Life writes it", "You send", 0.66f)
                else Example("Answer Robin about Friday", null, if (works) "You write or ask" else "You write it", 0f),
                if (works && addsTodos) Example("Buy milk", "Life adds it", null, 1f)
                else if (starts) Example("Buy milk", "Life suggests it", "You approve", 0.55f)
                else Example("Buy milk", null, "You add it", 0f),
                if (starts) Example("Taxi for the earlier train", "Life finds 3 options", "You pick", 0.66f)
                else Example("Taxi for the earlier train", null, if (works) "You ask for it" else "You do it", 0f),
            )
        }

    /** What moves on the way to `next`: "Draft replies on and New to-dos on"; null when nothing does. */
    fun movedTo(next: AutomationParts, label: (String) -> String): String? {
        val moved = SettingsMap.automationParts.zip(all.zip(next.all)).filter { (_, isOn) -> isOn.first != isOn.second }
            .map { (key, isOn) -> "${label(key)} ${if (isOn.second) "on" else "off"}" }
        return if (moved.size < 2) moved.firstOrNull() else moved.dropLast(1).joinToString(", ") + " and " + moved.last()
    }

    private val all get() = listOf(works, onlyWhenAsked, drafts, addsTodos)

    companion object {
        /** Null when a part isn't known: a picture is never guessed. With no to-do app nothing can add to-dos. */
        fun of(needsTodoApp: Boolean, isOn: (String) -> Boolean?): AutomationParts? {
            val (works, onlyWhenAsked, drafts, addsTodos) = SettingsMap.automationParts.map { if (it == "autoAdd" && needsTodoApp) false else isOn(it) ?: return null }
            return AutomationParts(works, onlyWhenAsked, drafts, addsTodos)
        }
    }
}

/** The four parts as his switches show them now. */
fun SettingsView.automationParts(shown: (Setting) -> JsonElement?): AutomationParts? =
    AutomationParts.of(automation?.needsTodoApp == true) { key -> setting(key)?.takeIf { !it.isUnavailable }?.let(shown)?.isOn }

/** The parts as choosing `level` would leave them. */
fun SettingsView.automationParts(level: String): AutomationParts? = automation?.let { now ->
    now.levels.firstOrNull { it.id == level }?.let { choice -> AutomationParts.of(now.needsTodoApp) { choice.parts[it] } }
}

/** Life's answer to a change of the level. */
data class AutomationChange(
    /** What Undo sends back as it came; null when nothing moved. */
    val undo: JsonElement?,
    /** What an Undo could not put back, in Life's words. */
    val note: String?,
) {
    companion object {
        const val KEY = "automationLevel"

        /** From the level's own row, among each setting that moved. Life made the change it answers: an answer without that
         * row only has no way back, and is never a refusal. */
        fun of(answer: JsonElement): AutomationChange {
            val row = answer.items.firstOrNull { it.parts["key"]?.text == KEY }?.parts.orEmpty()
            return AutomationChange(row["undo"] as? JsonObject, row["note"]?.text)
        }
    }
}

/**
 * How much Life does unasked, changed as one: his pick at once, one change at a time, then what it moved and its Undo. What
 * came of a change belongs to the visit of the page it was made on, and to the pairing it was made with. Used from the main
 * thread.
 */
class AutomationModel(private val settings: SettingsModel, private val scope: CoroutineScope) {
    /** What his last change did: `words` for him, `undo` what puts it back. */
    data class Outcome(val visit: Long, val pairing: String?, val words: String?, val undo: JsonElement? = null, val problem: String? = null)

    /** `landed`: the read of his settings that stood when its answer came. */
    private data class Pick(val level: String, val landed: Int)

    private var picked by mutableStateOf<Pick?>(null)

    /** The level he picked, while it is on its way or Life was not read since: the one before it would be told as his. */
    val pending: String? get() = picked?.takeIf { isBusy || it.landed == settings.landed }?.level
    /** One change at a time, Undo included. */
    var isBusy by mutableStateOf(false)
        private set
    private var last by mutableStateOf<Outcome?>(null)

    private val pairing: String? get() = settings.view?.settings?.firstOrNull()?.readFrom

    fun outcome(visit: Long): Outcome? = last?.takeIf { it.visit == visit && it.pairing == pairing }

    fun choose(level: String, visit: Long, isConfirmed: Boolean) = change(visit, JsonPrimitive(level), level, isConfirmed)

    /** Life puts back exactly what the change replaced. */
    fun undo(visit: Long) {
        val undo = outcome(visit)?.undo ?: return
        change(visit, JsonObject(mapOf("undo" to undo)), level = null, isConfirmed = false)
    }

    private fun change(visit: Long, value: JsonElement, level: String?, isConfirmed: Boolean) {
        if (isBusy) return
        val view = settings.view ?: return
        val before = view.automationParts(settings::shown)
        val was = outcome(visit)
        isBusy = true
        picked = level?.let { Pick(it, settings.landed) }
        last = null
        scope.launch {
            val sent = settings.changeTogether { it.changeAutomation(value, isConfirmed) }
            isBusy = false
            picked = null
            val (result, now) = sent ?: return@launch
            fun ended(words: String?, undo: JsonElement? = null, problem: String? = null) { last = Outcome(visit, pairing, words, undo, problem) }
            val moved = before?.let { from -> now?.automationParts(settings::shown)?.let { from.movedTo(it) { key -> now.setting(key)?.label ?: key } } }
            val failure = result.exceptionOrNull() as LifeError?
            val done = result.getOrNull()
            if (now == null && failure?.isLost != false) picked = level?.let { Pick(it, settings.landed) }
            when {
                // Undone: the choice above says it, and only what could not be put back is told.
                done != null && level == null -> ended(done.note)
                done != null -> ended(moved?.let { "Changed: $it." } ?: "Changed.".takeIf { done.undo != null }, done.undo)
                // Life's reason stays; it would refuse the same Undo again.
                !failure!!.isLost -> ended(was?.words.takeIf { level != null }, was?.undo.takeIf { level != null }, failure.reason)
                now == null -> ended(null, problem = SettingsModel.UNKNOWN)
                // It landed, though with no way back known.
                (if (level != null) now.automation?.level == level else moved != null) -> ended(moved?.let { "Changed: $it." })
                else -> ended(was?.words, was?.undo, SettingsModel.NOT_KEPT)
            }
        }
    }
}
