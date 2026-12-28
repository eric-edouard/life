package com.ericedouard.life.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull

/**
 * One tap that moves setting `key` to another value, with one way back; it never goes back by itself. What came of it belongs
 * to the visit of the page it was made on, and to the pairing it was made with. Used from the main thread.
 */
class SettingSwitch(private val settings: SettingsModel, private val scope: CoroutineScope, private val key: String) {
    /** `undo`: the value before, null once undone or not kept. */
    data class Outcome(val visit: Long, val pairing: String, val words: String? = null, val undo: JsonElement? = null, val problem: String? = null)

    var isBusy by mutableStateOf(false)
        private set
    private var last by mutableStateOf<Outcome?>(null)

    fun outcome(visit: Long): Outcome? = last?.takeIf { it.visit == visit && it.pairing == settings.view?.setting(key)?.readFrom }

    fun use(
        value: JsonElement,
        name: String,
        visit: Long,
        canUndo: Boolean = true,
        isConfirmed: Boolean = false,
        acceptsRetention: String? = null,
    ) {
        val setting = settings.view?.setting(key) ?: return
        val before = if (canUndo) (if (setting.isChanged) setting.value else JsonNull) else null
        write(setting, value, visit, isConfirmed = isConfirmed, acceptsRetention = acceptsRetention) {
            Outcome(visit, setting.readFrom, "Using $name now.", before)
        }
    }

    /** "Keep using it" on a paused model: accepts that model alone and changes no choice. */
    fun keepUsing(model: String, name: String, visit: Long) {
        val setting = settings.view?.setting(key) ?: return
        run(setting, visit, { settings.keepUsing(setting, model) }) { Outcome(visit, setting.readFrom, "Life can use $name now.") }
    }

    fun undo(visit: Long) {
        val back = outcome(visit)?.undo ?: return
        val setting = settings.view?.setting(key) ?: return
        write(setting, back, visit) { Outcome(visit, setting.readFrom, "Back to how it was.") }
    }

    private fun write(
        setting: Setting,
        value: JsonElement,
        visit: Long,
        isConfirmed: Boolean = false,
        acceptsRetention: String? = null,
        kept: () -> Outcome,
    ) {
        if (isBusy) return
        fun send(confirmed: Boolean) = run(setting, visit, { settings.sent(setting, value, confirmed, acceptsRetention) }, kept)
        if (isConfirmed) send(true) else settings.asking(setting, value, ::send)
    }

    private fun run(setting: Setting, visit: Long, send: suspend () -> SettingSave, kept: () -> Outcome) {
        if (isBusy) return
        isBusy = true
        scope.launch {
            val save = send()
            isBusy = false
            val was = outcome(visit)
            last = when (save) {
                SettingSave.Saved -> kept()
                is SettingSave.Refused -> Outcome(visit, setting.readFrom, was?.words, was?.undo, save.why)
                is SettingSave.Unknown -> Outcome(visit, setting.readFrom, problem = save.why)
                SettingSave.Passed -> null
            }
        }
    }
}
