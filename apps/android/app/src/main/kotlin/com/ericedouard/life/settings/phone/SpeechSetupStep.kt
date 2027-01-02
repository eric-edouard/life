package com.ericedouard.life.settings.phone

import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingsView

/** The step that gives his computer its speech service (iOS `SpeechSetup`). */
internal sealed interface SpeechSetupStep {
    /** The speech models wait for his yes, given on this phone. */
    data object Models : SpeechSetupStep
    /** The `transcription` step, finished at the computer. */
    data class AtComputer(val isRepair: Boolean) : SpeechSetupStep

    companion object {
        /** Null unless the computer itself says something is left to set up: done, downloading, failed and unread offer none. */
        fun of(settings: SettingsView?): SpeechSetupStep? {
            // First: the step can read done while the models still wait for his yes.
            val models = settings?.speechModels
            if (models?.state == "needs_consent" && models.mode == "full") return Models
            return when (settings?.macStep("transcription")?.status) {
                MacStep.Status.Needed, MacStep.Status.Waiting -> AtComputer(isRepair = false)
                MacStep.Status.Broken -> AtComputer(isRepair = true)
                MacStep.Status.Done, MacStep.Status.Unknown, null -> null
            }
        }
    }
}
