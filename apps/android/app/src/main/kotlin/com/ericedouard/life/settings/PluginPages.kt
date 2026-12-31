package com.ericedouard.life.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import kotlinx.serialization.json.JsonPrimitive

/** Lists installed plugins from `read_settings.plugins`, with inline switches, Review pills, and Can’t run state (Screen 6). */
@Composable
internal fun PluginsAreaRows(
    view: SettingsView,
    model: SettingsModel,
    onOpenPlugin: (String) -> Unit,
) {
    val plugins = view.plugins
    if (plugins.isEmpty()) {
        BasicText(
            "No plugins yet. Ask one of your agents to make one, or put one in Life’s plugins folder.",
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 64.dp, start = 24.dp, end = 24.dp),
            style = small(Brand.current.muted).copy(textAlign = TextAlign.Center),
        )
        return
    }
    val isDark = isSystemInDarkTheme()
    val brand = Brand.current
    val needsReview = plugins.filter { it.needsApproval == true && it.error == null }
    val approved = plugins.filter { it.needsApproval != true && it.error == null }
    val broken = plugins.filter { it.error != null }

    for (plugin in needsReview) {
        val accent = plugin.appearance?.accent?.resolveArgb(isDark)?.let(::Color) ?: brand.ai
        val iconRes = pluginSymbolDrawable(plugin.appearance?.symbol) ?: R.drawable.ic_sparkle
        PlainRow(
            title = plugin.name,
            detail = "New, turned off",
            modifier = Modifier.clickable(role = Role.Button) { onOpenPlugin(plugin.id) },
            leading = { PluginIconTile(accent = accent, iconRes = iconRes, isOn = false) },
            trailing = {
                Box(
                    Modifier
                        .clip(RoundedCornerShape(50))
                        .background(brand.ink)
                        .clickable(role = Role.Button) { onOpenPlugin(plugin.id) }
                        .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText("Review", style = small(brand.page).copy(fontWeight = FontWeight.SemiBold))
                }
            },
        )
    }

    if (needsReview.isNotEmpty() && (approved.isNotEmpty() || broken.isNotEmpty())) {
        Spacer(Modifier.height(10.dp))
    }

    for (plugin in approved) {
        val accent = plugin.appearance?.accent?.resolveArgb(isDark)?.let(::Color) ?: brand.ai
        val iconRes = pluginSymbolDrawable(plugin.appearance?.symbol) ?: R.drawable.ic_sparkle
        if (plugin.isPendingApproval) {
            PlainRow(
                title = plugin.name,
                detail = "Waiting for approval",
                modifier = Modifier.clickable(role = Role.Button) { onOpenPlugin(plugin.id) },
                leading = { PluginIconTile(accent = accent, iconRes = iconRes, isOn = false) },
            )
        } else {
            val enabledSetting = view.pluginSettings(plugin.id).firstOrNull { it.key == "plugin.${plugin.id}._enabled" }
            val isOn = enabledSetting?.let(model::shown)?.isOn ?: plugin.isEnabled
            val detail = if (isOn) plugin.description?.takeIf { it.isNotBlank() } ?: "On" else "Off"
            PlainRow(
                title = plugin.name,
                detail = detail,
                modifier = Modifier.clickable(role = Role.Button) { onOpenPlugin(plugin.id) },
                leading = { PluginIconTile(accent = accent, iconRes = iconRes, isOn = isOn) },
                trailing = {
                    if (enabledSetting != null) {
                        Switch(
                            checked = isOn,
                            onCheckedChange = { next -> model.change(enabledSetting, JsonPrimitive(next), isConfirmed = next) },
                            modifier = Modifier.semantics { contentDescription = plugin.name },
                            colors = SwitchDefaults.colors(
                                checkedTrackColor = accent,
                                checkedThumbColor = Color.White,
                                uncheckedTrackColor = brand.tint,
                                uncheckedBorderColor = Color.Transparent,
                            ),
                        )
                    }
                },
            )
            enabledSetting?.let { setting ->
                model.refusal(setting.key)?.let { Said(it, isProblem = true) }
            }
        }
    }

    for (plugin in broken) {
        val iconRes = pluginSymbolDrawable(plugin.appearance?.symbol) ?: R.drawable.ic_sparkle
        PlainRow(
            title = plugin.name,
            detail = "Can’t run",
            isFlagged = true,
            modifier = Modifier.clickable(role = Role.Button) { onOpenPlugin(plugin.id) },
            leading = { PluginIconTile(accent = brand.flag, iconRes = iconRes, isOn = false) },
        )
    }
}

@Composable
private fun PluginIconTile(accent: Color, iconRes: Int, isOn: Boolean) {
    val tint = if (isOn) accent else Brand.current.muted
    Box(
        Modifier
            .size(36.dp)
            .clip(CircleShape)
            .background(tint.copy(alpha = 0.16f)),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painterResource(iconRes),
            contentDescription = null,
            tint = tint,
            modifier = Modifier.size(20.dp),
        )
    }
}

private fun formatMemoryScopes(scopes: List<String>): String {
    val named = scopes.map { scope ->
        when (scope) {
            "chat" -> "chats"
            "day" -> "your days"
            "matters" -> "matters"
            "messages" -> "messages"
            "observations" -> "facts"
            "people" -> "people"
            "places" -> "places"
            else -> scope
        }
    }
    val joined = when (named.size) {
        0 -> ""
        1 -> named[0]
        else -> "${named.dropLast(1).joinToString(", ")} and ${named.last()}"
    }
    return joined.replaceFirstChar { it.uppercase() }
}

@Composable
private fun PluginFactsBlock(plugin: SettingsPlugin) {
    val brand = Brand.current
    val facts = buildList {
        plugin.reads?.takeIf { it.isNotEmpty() }?.let { add(Triple("Reads", formatMemoryScopes(it), false)) }
        plugin.talksTo?.takeIf { it.isNotEmpty() }?.let { add(Triple("Talks to", it.joinToString(", "), false)) }
        if (plugin.capabilities?.contains("actions") == true) {
            add(Triple("Asks you before", "Running any action", false))
        }
        plugin.missingSecrets?.takeIf { it.isNotEmpty() }?.let { add(Triple("Still needs", it.joinToString(", "), true)) }
    }
    if (facts.isEmpty()) return
    Column(Modifier.inset.padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for ((label, value, isFlagged) in facts) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                BasicText(label, style = small(brand.muted))
                BasicText(
                    value,
                    style = small(if (isFlagged) brand.flag else brand.ink).copy(fontWeight = FontWeight.SemiBold),
                    modifier = Modifier.padding(start = 16.dp),
                )
            }
        }
    }
}

/** One generic page for any installed plugin: hero banner, name, description, switch, and `plugin.<id>.*` rows. */
@Composable
internal fun PluginDetailRows(
    view: SettingsView,
    pluginId: String,
    model: SettingsModel,
    onOpenSetting: (Setting) -> Unit,
    onClose: () -> Unit = {},
) {
    val plugin = view.plugin(pluginId)
    if (plugin == null) {
        Said("This plugin is no longer installed.", isLarge = true)
        return
    }
    val brand = Brand.current
    val isDark = isSystemInDarkTheme()
    val isBroken = plugin.error != null
    val needsReview = plugin.needsApproval == true && !isBroken
    val accent = if (isBroken) brand.flag else plugin.appearance?.accent?.resolveArgb(isDark)?.let(::Color) ?: brand.ai
    val iconRes = pluginSymbolDrawable(plugin.appearance?.symbol) ?: R.drawable.ic_sparkle
    val allRows = view.pluginSettings(pluginId)
    val enabledKey = "plugin.$pluginId._enabled"
    val enabledSetting = allRows.firstOrNull { it.key == enabledKey }
    val fieldRows = allRows.filter { it.key != enabledKey }
    val shownEnabled = enabledSetting?.let(model::shown)?.isOn ?: plugin.isEnabled

    PluginHeroCard(accent, iconRes)

    if (isBroken) {
        Said(plugin.error ?: "This plugin can’t run.", isLarge = true)
        Pill("Close", primary = false, Modifier.inset.padding(top = 12.dp).fillMaxWidth(), onClick = onClose)
        return
    }

    plugin.description?.takeIf { it.isNotBlank() }?.let { desc ->
        Said(desc)
    }

    if (needsReview) {
        PluginFactsBlock(plugin)
        enabledSetting?.let { setting ->
            model.refusal(setting.key)?.let { Said(it, isProblem = true) }
            Row(
                Modifier.inset.padding(top = 12.dp).fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Pill("Not now", primary = false, Modifier.weight(1f), onClick = onClose)
                Pill("Turn on", primary = true, Modifier.weight(1f)) {
                    model.change(setting, JsonPrimitive(true), isConfirmed = true)
                }
            }
        }
        return
    }

    if (plugin.isPendingApproval) {
        Said("Waiting for approval. Approve this plugin on your phone before turning it on.", isProblem = true)
        PluginFactsBlock(plugin)
        return
    }

    val canToggle = enabledSetting != null && !plugin.isPendingApproval
    AccentSwitchRow(
        title = "On",
        isOn = shownEnabled,
        isEnabled = canToggle,
        accent = accent,
        onToggle = { next ->
            if (enabledSetting != null) model.change(enabledSetting, JsonPrimitive(next), isConfirmed = next)
        },
    )
    enabledSetting?.let { setting ->
        model.refusal(setting.key)?.let { Said(it, isProblem = true) }
    }
    PluginFactsBlock(plugin)

    for (setting in fieldRows) {
        val shown = model.shown(setting)
        val label = shortPluginSettingLabel(setting, plugin.name)
        when (setting.control.kind) {
            SettingControl.Kind.Switch -> {
                val isOn = shown?.isOn == true
                AccentSwitchRow(
                    title = label,
                    isOn = isOn,
                    isEnabled = shown != null && setting.isKnown(shown) && !plugin.isPendingApproval,
                    accent = accent,
                    onToggle = { model.change(setting, JsonPrimitive(it)) },
                )
            }
            SettingControl.Kind.Pills -> {
                val choices = setting.choices.orEmpty()
                if (choices.isNotEmpty()) {
                    SettingsHeading(label)
                    ChoiceSelector(
                        label = label,
                        choices = choices.map { it.value to it.label },
                        selection = shown,
                        isEnabled = !plugin.isPendingApproval,
                    ) { picked ->
                        model.change(setting, picked)
                    }
                } else {
                    SettingsRow(label, setting.now(shown)) { onOpenSetting(setting) }
                }
            }
            else -> {
                SettingsRow(label, setting.now(shown)) { onOpenSetting(setting) }
            }
        }
        model.refusal(setting.key)?.let { Said(it, isProblem = true) }
    }
}

private fun shortPluginSettingLabel(setting: Setting, pluginName: String): String {
    if (setting.key.endsWith("._chats")) return "Chats it sees"
    val prefix = "$pluginName: "
    return if (setting.label.startsWith(prefix)) setting.label.removePrefix(prefix) else setting.label
}

/** The plugin's symbol, large on its accent. */
@Composable
private fun PluginHeroCard(accent: Color, iconRes: Int) =
    HeroCard(accent) { Icon(painterResource(iconRes), contentDescription = null, tint = accent, modifier = Modifier.size(44.dp)) }

/** The tinted card at the top of a page, with its picture. */
@Composable
internal fun HeroCard(accent: Color, picture: @Composable () -> Unit) = Box(
    Modifier
        .inset
        .padding(vertical = 8.dp)
        .fillMaxWidth()
        .height(132.dp)
        .clip(RoundedCornerShape(24.dp))
        .background(accent.copy(alpha = 0.13f)),
    contentAlignment = Alignment.Center,
) { picture() }

@Composable
internal fun AccentSwitchRow(
    title: String,
    isOn: Boolean,
    isEnabled: Boolean,
    accent: Color,
    onToggle: (Boolean) -> Unit,
) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    PlainRow(
        title = title,
        modifier = Modifier
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .clickable(enabled = isEnabled, role = Role.Switch) {
                haptics.performHapticFeedback(if (!isOn) HapticFeedbackType.ToggleOn else HapticFeedbackType.ToggleOff)
                onToggle(!isOn)
            },
        trailing = {
            Switch(
                checked = isOn,
                onCheckedChange = null,
                enabled = isEnabled,
                colors = SwitchDefaults.colors(
                    checkedThumbColor = Color.White,
                    checkedTrackColor = accent,
                    checkedBorderColor = Color.Transparent,
                    uncheckedThumbColor = Color.White,
                    uncheckedTrackColor = brand.tint,
                    uncheckedBorderColor = Color.Transparent,
                ),
            )
        },
    )
}
