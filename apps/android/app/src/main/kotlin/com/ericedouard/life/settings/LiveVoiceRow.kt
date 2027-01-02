package com.ericedouard.life.settings

import androidx.compose.runtime.Composable

/** The page's row on Pendant's: he can talk with or without a pendant. */
@Composable
internal fun LiveVoiceRow(view: SettingsView, open: (SettingsPath) -> Unit) {
    val providers = view.liveVoice
    if (providers.isEmpty()) return
    SettingsRow("Live voice", providers.firstOrNull { it.isOn }?.name ?: if (providers.any { it.hasKey }) "Off" else "Not set up") {
        open(SettingsPath.LiveVoice)
    }
}
