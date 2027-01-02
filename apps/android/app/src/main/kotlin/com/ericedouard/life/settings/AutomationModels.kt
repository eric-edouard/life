package com.ericedouard.life.settings

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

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
