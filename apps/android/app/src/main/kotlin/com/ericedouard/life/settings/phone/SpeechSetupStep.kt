package com.ericedouard.life.settings.phone

import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingsView
import kotlinx.serialization.json.JsonPrimitive

/** The step that gives his computer its speech service (iOS `SpeechSetup`). */
internal sealed interface SpeechSetupStep {
    /** The speech models wait for his yes, given on this phone. */
    data object Models : SpeechSetupStep
    /** The `transcription` step, finished at the computer. */
    data class AtComputer(val isRepair: Boolean) : SpeechSetupStep

    companion object {
        /** Null unless the computer itself says something is left to set up: done, downloading, failed and unread offer none. */
        fun of(settings: SettingsView?): SpeechSetupStep? {
            val models = settings?.speechModels
            // First: full speech writes a field's words with Recordings off, and the step then still reads needed.
            if (models?.mode == "full") return if (models.state == "needs_consent") Models else null
            // An older computer names no mode once he said yes: its step could send him back to setup for good.
            val isGranted = settings?.setting("voice.speechModelsConsent")?.value == JsonPrimitive(true)
            if (models != null && models.mode == null && models.state != "off" && isGranted) return null
            return when (settings?.macStep("transcription")?.status) {
                MacStep.Status.Needed, MacStep.Status.Waiting -> AtComputer(isRepair = false)
                MacStep.Status.Broken -> AtComputer(isRepair = true)
                MacStep.Status.Done, MacStep.Status.Unknown, null -> null
            }
        }
    }
}
