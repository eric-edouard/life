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
import com.ericedouard.life.settings.PhonePage
import com.ericedouard.life.settings.SettingLine
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPage
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.openSettings

/** Resolved destination for one key inside a `life:settings` answer block (matches Swift's `SettingsPlace`). */
internal sealed interface SettingsBlockItem {
    data class Phone(val page: PhonePage) : SettingsBlockItem
    data class SettingKey(val key: String) : SettingsBlockItem

    companion object {
        fun resolve(keys: List<String>?): List<SettingsBlockItem> =
            keys.orEmpty().mapNotNull { raw ->
                val key = raw.trim().ifEmpty { return@mapNotNull null }
                val phone = PhonePage.entries.firstOrNull { it.id == key }
                if (phone != null) Phone(phone) else SettingKey(key)
            }

        fun titleOf(page: PhonePage): String = when (page) {
            PhonePage.Permissions -> "Permissions"
            PhonePage.Connection -> "Connection"
            PhonePage.Diagnostics -> "Diagnostics"
            PhonePage.PhoneBackup -> "Backup"
            PhonePage.Pair -> "Pair with your computer"
        }
    }
}

/**
 * Ask Life's inline settings block (`SettingsAnswerBlock.swift`, row A095): renders each setting named in `keys`
 * with `SettingLine` (editable switches in place, value/detail and tap-to-open otherwise), resolves phone-only
 * `PhonePage` keys to rows that open them, or shows a row to Settings when `keys` is empty/null. An optional `offer`
 * adds one switch whose tap sends `offer.label` to Life and stays on once sent.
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

    val items = remember(block.keys) { SettingsBlockItem.resolve(block.keys) }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (items.isEmpty()) {
            SettingsRow("Settings") { app.pages.open(SettingsPage) }
        } else {
            items.forEach { item ->
                when (item) {
                    is SettingsBlockItem.Phone -> {
                        SettingsRow(SettingsBlockItem.titleOf(item.page)) {
                            app.openSettings(SettingsOpening(listOf(SettingsPath.Phone(item.page))))
                        }
                    }
                    is SettingsBlockItem.SettingKey -> {
                        val setting = view?.setting(item.key)
                        if (setting != null && view != null) {
                            SettingLine(app, view, setting)
                        }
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
