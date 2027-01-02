package com.ericedouard.life.settings.networks

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.ericedouard.life.messaging.NetworkMark
import com.ericedouard.life.settings.BlockedChannelRows
import com.ericedouard.life.settings.ChoiceSelector
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.MESSAGE_CHANNELS
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.parts
import com.ericedouard.life.settings.text
import com.ericedouard.life.settings.with
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Row detail on Interruptions and Messaging networks per UI Spec section 1.1. */
internal fun messageNotificationsSummary(
    reaches: List<NetworkReach>?,
    setting: Setting?,
    shown: JsonElement?,
): String {
    if (reaches == null || setting == null || shown == null || !setting.isKnown(shown)) return "Unknown"
    if (reaches.isEmpty()) return "Off"
    val onCount = reaches.count { shown.parts[it.source]?.isOn == true }
    return when (onCount) {
        0 -> "Off"
        reaches.size -> "On for all apps"
        else -> "On for $onCount of ${reaches.size} apps"
    }
}

/** Builds a full-map replacement for `messaging.messageNotifications` setting every connected network atomically. */
internal fun allAppsAtomicMap(
    reaches: List<NetworkReach>,
    existing: JsonElement?,
    turnOn: Boolean,
): JsonObject {
    val updated = existing?.parts.orEmpty().toMutableMap()
    for (reach in reaches) {
        updated[reach.source] = JsonPrimitive(turnOn)
    }
    return JsonObject(updated)
}

/** Helper description for `messaging.groupNotifications` choices (UI Spec section 1.1). */
internal fun groupNotificationsNote(value: String?): String? = when (value) {
    "all" -> "Every message in a group notifies you."
    "quiet" -> "Group messages arrive with no sound."
    "off" -> "Groups don’t notify you, unless you turn one on."
    else -> null
}

private val GROUP_CHOICES = listOf(
    "all" to "All",
    "quiet" to "Quiet",
    "off" to "Off",
)

/**
 * Message notifications settings body (UI Spec section 1.1).
 * Takes narrow state + callbacks so it never back-imports root `App`.
 */
@Composable
internal fun MessageNotificationsBody(
    view: SettingsView,
    settingsModel: SettingsModel,
    networksModel: NetworksModel,
    integrations: List<Integration>?,
    isOutOfReach: Boolean,
    isNotificationsAllowed: Boolean,
    openPermissions: () -> Unit,
    openNetworks: () -> Unit,
) {
    if (!isNotificationsAllowed) {
        SettingsRow(
            "Notifications",
            "Off on this phone, so Life can’t notify you",
            isFlagged = true,
            open = openPermissions,
        )
    } else {
        BlockedChannelRows(MESSAGE_CHANNELS)
    }
    val reaches = networksModel.reaches
    if (reaches == null) {
        val problem = networksModel.problem
        if (problem != null) {
            Said(problem, isProblem = true)
            Pill("Try again", primary = false, Modifier.inset.padding(vertical = 4.dp), onClick = networksModel::readAgain)
        } else {
            Said("One moment")
        }
        return
    }
    if (reaches.isEmpty()) {
        Said("Connect a messaging app first.", isLarge = true)
        Pill("Messaging networks", primary = false, Modifier.inset.padding(vertical = 4.dp), onClick = openNetworks)
        return
    }

    val msgSetting = view.setting(SettingsMap.MESSAGE_NOTIFICATIONS)
    val msgShown = msgSetting?.let(settingsModel::shown)?.takeIf(msgSetting::isKnown)
    val canEdit = !isOutOfReach && msgSetting != null && msgShown != null
    val onCount = reaches.count { msgShown?.parts?.get(it.source)?.isOn == true }
    val allOn = onCount == reaches.size
    val byNetwork = integrations.orEmpty()
        .filter { it.group == "messaging" && it.network != null }
        .associateBy { it.network!! }

    Column(Modifier.alpha(if (isOutOfReach) 0.5f else 1f)) {
        if (reaches.size > 1) {
            val partialDetail = if (onCount in 1 until reaches.size) "On for $onCount of ${reaches.size} apps" else null
            SwitchRow(
                title = "All apps",
                detail = partialDetail,
                isOn = allOn,
                isEnabled = canEdit,
            ) { next ->
                if (msgSetting != null) {
                    settingsModel.changePart(msgSetting) { allAppsAtomicMap(reaches, it, next) }
                }
            }
        }
        val haptics = LocalHapticFeedback.current
        for (reach in reaches) {
            val isOn = msgShown?.parts?.get(reach.source)?.isOn == true
            val network = MessagingNetwork(reach.source, reach.label, reach, byNetwork[reach.source])
            val isSignedOut = network.connection == "Signed out"
            val toggle = Modifier.toggleable(isOn, enabled = canEdit, role = Role.Switch) { next ->
                haptics.performHapticFeedback(if (next) HapticFeedbackType.ToggleOn else HapticFeedbackType.ToggleOff)
                if (msgSetting != null) {
                    settingsModel.changePart(msgSetting) { it.with(reach.source, JsonPrimitive(next)) }
                }
            }
            PlainRow(
                title = reach.label,
                detail = if (isSignedOut) "Signed out" else null,
                modifier = toggle,
                isFlagged = isSignedOut,
                leading = { NetworkMark(reach.source, Modifier.size(28.dp)) },
                trailing = {
                    Switch(
                        checked = isOn,
                        onCheckedChange = null,
                        enabled = canEdit,
                        colors = SwitchDefaults.colors(
                            uncheckedTrackColor = Brand.current.tint,
                            uncheckedBorderColor = Color.Transparent,
                        ),
                    )
                },
            )
        }
        msgSetting?.let { settingsModel.refusal(it.key)?.let { why -> Said(why, isProblem = true) } }

        AnimatedVisibility(visible = onCount > 0) {
            Column {
                val groupSetting = view.setting(SettingsMap.GROUP_NOTIFICATIONS)
                val groupShown = groupSetting?.let(settingsModel::shown)?.takeIf(groupSetting::isKnown)?.text
                SettingsHeading("Group chats")
                ChoiceSelector(
                    label = "Group chats",
                    choices = GROUP_CHOICES,
                    selection = groupShown,
                    isEnabled = !isOutOfReach && groupSetting != null,
                ) { picked ->
                    if (groupSetting != null) {
                        settingsModel.change(groupSetting, JsonPrimitive(picked))
                    }
                }
                groupNotificationsNote(groupShown)?.let { Said(it) }
                groupSetting?.let { settingsModel.refusal(it.key)?.let { why -> Said(why, isProblem = true) } }
                Said("Getting a message twice? Turn off notifications in the other app.")
            }
        }
    }
}
