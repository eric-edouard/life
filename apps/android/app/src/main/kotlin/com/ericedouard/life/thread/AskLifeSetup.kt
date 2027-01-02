package com.ericedouard.life.thread

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.ericedouard.life.App
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.ai.AskLifeReadiness
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.keepsRoomOnly

private const val SET_UP = "Set up AI on your computer"

/** Under an ask that found Ask Life not set up, paused or with no account: the place that settles it, then the same ask
 * again, on his tap alone. */
@Composable
internal fun SetupForFailedAsk(app: App, entry: ThreadEntry, isLatest: Boolean) {
    val settings = app.store.settingsModel
    val readiness = AskLifeReadiness.of(settings.view)
    var wasMissing by rememberSaveable(entry.id) { mutableStateOf(false) }
    if (isLatest) WhileInFront { settings.refresh() }
    LaunchedEffect(readiness) {
        if (readiness == AskLifeReadiness.NeedsSetup || readiness == AskLifeReadiness.NeedsAccount) wasMissing = true
    }
    Box {
        // The longest label holds the row's room, so a late read moves nothing at any text size.
        Pill(SET_UP, primary = false, Modifier.keepsRoomOnly(true)) {}
        when (FailedAskSetupStep.of(entry, readiness, wasMissing, isLatest)) {
            FailedAskSetupStep.SetUpAi -> Pill(SET_UP, primary = false) { app.openOnComputer("ai") }
            FailedAskSetupStep.Automation -> SettingsPill(app, SettingsArea.Automation)
            FailedAskSetupStep.AiUsage -> SettingsPill(app, SettingsArea.AiUsage)
            FailedAskSetupStep.Again -> AskAgain(app, entry)
            null -> {}
        }
    }
}

/** An empty chat Ask Life can't answer in yet: why, as far as the computer said, and the one place that settles it. */
@Composable
internal fun SetupBeforeFirstAsk(app: App) {
    val settings = app.store.settingsModel.view
    when (AskLifeReadiness.of(settings)) {
        AskLifeReadiness.NeedsSetup -> {
            QuietNote("Set up AI to ask Life questions.")
            Pill(SET_UP, primary = false) { app.openOnComputer("ai") }
        }
        AskLifeReadiness.Paused -> {
            QuietNote("Ask Life is paused.")
            SettingsPill(app, SettingsArea.Automation)
        }
        AskLifeReadiness.NeedsAccount -> {
            QuietNote("Choose an AI account for Ask Life.")
            SettingsPill(app, SettingsArea.AiUsage)
        }
        AskLifeReadiness.Ready -> QuietNote("Ask Life anything")
        AskLifeReadiness.Unknown -> {
            QuietNote(
                if (MainSessionPillPresentation.needsAISetup(settings)) "Set up AI in Settings to ask Life questions."
                else "Life couldn’t check your AI account.",
            )
            SettingsPill(app, SettingsArea.AiUsage)
        }
    }
}

/** Opens one area of Settings, and changes nothing there. */
@Composable
private fun SettingsPill(app: App, area: SettingsArea) = Pill("Settings › ${area.title}", primary = false) {
    app.openSettings(SettingsOpening(listOf(SettingsPath.Area(area))))
}
