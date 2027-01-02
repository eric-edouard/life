package com.ericedouard.life.thread

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.ai.AskLifeReadiness
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.keepsRoomOnly

private val FailedAskSetupStep.label: String
    get() = when (this) {
        FailedAskSetupStep.SetUpAi -> "Set up AI on your computer"
        FailedAskSetupStep.Automation -> "Settings › ${SettingsArea.Automation.title}"
        FailedAskSetupStep.AiUsage -> "Settings › ${SettingsArea.AiUsage.title}"
        FailedAskSetupStep.Again -> "Try again"
    }

/** Under the newest ask, when it found Ask Life not set up, paused or with no account: why, or that it is over, and the place
 * that settles it, then the same ask `again`, on his tap alone. */
@Composable
internal fun SetupForFailedAsk(settings: SettingsModel, entry: ThreadEntry, open: (FailedAskSetupStep) -> Unit, again: @Composable () -> Unit) {
    val readiness = AskLifeReadiness.of(settings.view)
    var wasMissing by rememberSaveable(entry.id) { mutableStateOf(false) }
    var hasRead by rememberSaveable(entry.id) { mutableStateOf(false) }
    WhileInFront { if (settings.refresh() != null) hasRead = true }
    LaunchedEffect(readiness) {
        if (readiness == AskLifeReadiness.NeedsSetup || readiness == AskLifeReadiness.NeedsAccount) wasMissing = true
    }
    val isRepaired = FailedAskSetupStep.isRepaired(entry, readiness, wasMissing, hasRead)
    val repaired = FailedAskSetupStep.repairedWords(entry)
    StepWords(
        repaired.takeIf { isRepaired }, entry.failure, if (isRepaired) Brand.current.ink else Brand.current.flag, longest = repaired,
    )
    Box {
        // The longest label holds the row's room, so a late read moves nothing at any text size.
        Pill(FailedAskSetupStep.SetUpAi.label, primary = false, Modifier.keepsRoomOnly(true)) {}
        when (val step = FailedAskSetupStep.of(entry, readiness, wasMissing, isLatest = true)) {
            null -> {}
            FailedAskSetupStep.Again -> again()
            else -> Pill(step.label, primary = false) { open(step) }
        }
    }
}

/** An empty chat Ask Life can't answer in yet: why, as far as the computer said, and the one place that settles it. */
@Composable
internal fun SetupBeforeFirstAsk(settings: SettingsView?, open: (FailedAskSetupStep) -> Unit) {
    val (why, step) = when (AskLifeReadiness.of(settings)) {
        AskLifeReadiness.NeedsSetup -> "Set up AI to ask Life questions." to FailedAskSetupStep.SetUpAi
        AskLifeReadiness.Paused -> "Automatic work is off, so Life can’t answer." to FailedAskSetupStep.Automation
        AskLifeReadiness.NeedsAccount -> "Choose an AI account for Ask Life." to FailedAskSetupStep.AiUsage
        AskLifeReadiness.Ready -> "Ask Life anything" to null
        AskLifeReadiness.Unknown ->
            if (MainSessionPillPresentation.needsAISetup(settings)) "Set up AI in Settings to ask Life questions." to FailedAskSetupStep.AiUsage
            else "Life couldn’t check your AI account." to FailedAskSetupStep.AiUsage
    }
    QuietNote(why)
    if (step != null) Pill(step.label, primary = false) { open(step) }
}
