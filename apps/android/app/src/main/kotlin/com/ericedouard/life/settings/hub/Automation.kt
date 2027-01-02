package com.ericedouard.life.settings.hub

import com.ericedouard.life.settings.*

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.ericedouard.life.settings.privacy.choose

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
