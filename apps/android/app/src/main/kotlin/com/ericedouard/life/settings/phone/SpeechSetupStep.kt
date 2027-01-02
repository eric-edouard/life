package com.ericedouard.life.settings.phone

import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingsView
import kotlinx.serialization.json.JsonPrimitive

/** What his tap can do about speech that failed (iOS `SpeechFailureStep`). */
internal sealed interface SpeechFailureStep {
    /** His yes, given again, starts the install over. */
    data object TryAgain : SpeechFailureStep
    /** Nothing here starts it: the computer tries by itself, and his tap reads how it stands. */
    data object CheckAgain : SpeechFailureStep
    /** It was never installed there: the `transcription` step is. */
    data class SetUp(val isRepair: Boolean) : SpeechFailureStep

    companion object {
        fun of(settings: SettingsView?): SpeechFailureStep {
            val step = SpeechSetupStep.of(settings)
            return when {
                // A named mode is installed by the computer itself, whatever the step says of Recordings.
                settings?.speechModels?.mode == null ->
                    if (step is SpeechSetupStep.AtComputer) SetUp(step.isRepair) else CheckAgain
                // Never a yes he didn’t give.
                settings.setting("voice.speechModelsConsent")?.value == JsonPrimitive(true) -> TryAgain
                else -> CheckAgain
            }
        }
    }
}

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
