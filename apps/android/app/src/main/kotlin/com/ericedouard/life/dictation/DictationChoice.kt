package com.ericedouard.life.dictation

import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.text
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull

/** Joins Settings' Dictation to his yes on this phone (`DictationConsent`): his pick, and each read of what Life holds. */
class DictationChoice(private val pairing: PairingStore, private val settings: SettingsModel, private val scope: CoroutineScope) {
    private val consent get() = pairing.dictation

    init {
        settings.carryOut(DictationConsent.SETTING, ::pick)
    }

    private fun pick(to: JsonElement) {
        val setting = settings.view?.setting(DictationConsent.SETTING) ?: return
        val mode = DictationMode.of(to.text)
        // `DictationMode` goes from the narrowest to the widest: only a wider choice asks "Are you sure?", as Life does.
        if (mode <= DictationMode.of(setting.value.text)) write(setting, to, mode, isConfirmed = false)
        else settings.asking(setting, to) { write(setting, to, mode, it) }
    }

    private fun write(setting: Setting, to: JsonElement, mode: DictationMode, isConfirmed: Boolean) {
        val picked = pairing.dictationPairing
        consent.narrowed(mode, picked)
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val save = settings.sent(setting, to, isConfirmed)
            // Paired again meanwhile, his yes was to the computer before.
            if (save == SettingSave.Saved && picked == pairing.dictationPairing) consent.accepted(mode, picked)
        }
    }

    fun follow(view: SettingsView) {
        // A half that can't be read now is not one that left: his yes waits for it, and nothing is sent meanwhile.
        if (pairing.status.value.unread.isNotEmpty()) return
        val setting = view.setting(DictationConsent.SETTING)
        val mustClear = consent.read(DictationMode.of(setting?.value?.text), pairing.dictationPairing)
        // Life still names the computer or the cloud for a choice that ended: back to its default, once at a time.
        if (mustClear && setting != null && !settings.isBusy(setting.key)) scope.launch { settings.sent(setting, JsonNull, confirmed = false) }
    }
}
