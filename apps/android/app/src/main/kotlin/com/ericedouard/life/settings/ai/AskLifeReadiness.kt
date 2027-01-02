package com.ericedouard.life.settings.ai

import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingsView

/** Whether Ask Life can answer, as far as the computer's last settings read proves it (the iPhone's `AskLifeReadiness`). */
enum class AskLifeReadiness {
    /** No AI was ever set up for it. */
    NeedsSetup,
    /** He turned it off. */
    Paused,
    /** It is on with no account chosen. */
    NeedsAccount,
    /** It is on, and its account is among those the computer can run. */
    Ready,
    /** Anything else, an older computer that only says "Off" included: never a reason to offer setup. */
    Unknown;

    companion object {
        fun of(settings: SettingsView?): AskLifeReadiness {
            val ask = settings?.aiOverview?.askLife ?: return Unknown
            return when {
                ask.setup == "needed" -> NeedsSetup
                ask.setup == "paused" -> Paused
                ask.setup != null || ask.effective == "Off" -> Unknown
                ask.hasNoAccount == true -> NeedsAccount
                // The `agents` step is done only once the accounts were read.
                ask.instanceId != null && ask.isUnready != true && settings.macStep("agents")?.status == MacStep.Status.Done -> Ready
                else -> Unknown
            }
        }
    }
}
