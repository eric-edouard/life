package com.ericedouard.life.blocks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsPage
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.openSettings

/**
 * Ask Life's inline settings block (`SettingsAnswerBlock.swift`, row A095): renders each setting named in `keys`
 * from `read_settings`, or a row to Settings when `keys` is empty/null. An optional `offer` adds one switch whose
 * tap sends `offer.label` to Life and stays on once sent.
 */
@Composable
internal fun SettingsAnswerBlock(
    app: App,
    block: LifeBlock.Settings,
    say: ((String) -> Boolean)?,
    modifier: Modifier = Modifier,
) {
    val model = app.store.settingsModel
    val view = model.view
    var isOffered by remember(block) { mutableStateOf(false) }

    LaunchedEffect(view == null) {
        if (view == null) model.refresh()
    }

    val keys = block.keys.orEmpty()
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (keys.isEmpty()) {
            SettingsRow("Settings") { app.pages.open(SettingsPage) }
        } else {
            keys.forEach { key ->
                val setting = view?.setting(key)
                if (setting != null) {
                    val valueLine = setting.now(model.shown(setting))
                    SettingsRow(setting.label, valueLine) {
                        app.openSettings(SettingsMap.openingOf(setting))
                    }
                }
            }
        }
        val offer = block.offer
        if (offer != null && say != null) {
            SwitchRow(offer.label, isOn = isOffered) {
                if (!isOffered) isOffered = say(offer.label)
            }
        }
    }
}
