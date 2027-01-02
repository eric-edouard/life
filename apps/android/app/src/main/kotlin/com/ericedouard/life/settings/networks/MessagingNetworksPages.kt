package com.ericedouard.life.settings.networks

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.answers.signInPINRef
import com.ericedouard.life.settings.phone.isLifeReached
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Pill
import kotlinx.serialization.json.JsonPrimitive
import com.ericedouard.life.settings.ChoiceSelector
import com.ericedouard.life.settings.Landing
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.SkipSetupStep
import com.ericedouard.life.settings.Standing
import com.ericedouard.life.settings.StepRow
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.parts
import com.ericedouard.life.settings.with

internal val App.messagingNetworks get() = MessagingNetwork.all(store.networks.reaches.orEmpty(), store.settingsModel.integrations)

@Composable
private fun ReadNetworks(app: App) {
    WhileInFront { app.store.networks.refresh() }
    WhileInFront { app.store.settingsModel.refreshIntegrations() }
}

/** The row that opens them from the phone's settings. */
@Composable
internal fun MessagingNetworksRow(app: App) {
    ReadNetworks(app)
    SettingsRow(
        app, SettingsPath.MessagingNetworks, "Messaging networks",
        MessagingNetwork.summary(app.store.networks.reaches, app.store.settingsModel.integrations),
        isFlagged = app.messagingNetworks.any { it.isFlagged },
    )
}

/** His messaging networks, each opening its sign-in and its choices. */
@Composable
internal fun MessagingNetworksContent(app: App) {
    val model = app.store.networks
    ReadNetworks(app)
    SettingsFrame(app, "Messaging networks", "Which apps can Life read and answer in?") { view ->
        val networks = app.messagingNetworks
        val reaches = model.reaches
        val msgSetting = view.setting(SettingsMap.MESSAGE_NOTIFICATIONS)
        val msgShown = msgSetting?.let(app.store.settingsModel::shown)
        if (!reaches.isNullOrEmpty()) {
            SettingsRow(
                app,
                SettingsPath.MessageNotifications,
                "Message notifications",
                messageNotificationsSummary(reaches, msgSetting, msgShown),
            )
        }
        NetworksNotRead(app, isEmpty = networks.isEmpty())
        if (networks.isEmpty() && reaches != null && app.store.settingsModel.integrations != null) Said("None yet.", isLarge = true)
        for (network in networks) {
            val messagesOn = msgShown?.takeIf { msgSetting.isKnown(it) }?.parts?.get(network.source)?.isOn == true
            SettingsRow(network.label, network.detail(network.reach?.let(model::alerts), messagesOn), network.isFlagged) {
                app.pages.open(MessagingNetworkPage(network.source, network.label))
            }
        }
        SkipSetupStep(app, Landing.Page(SettingsPath.MessagingNetworks))
    }
}

/** Why they can't be told, or that they are being read. */
@Composable
private fun NetworksNotRead(app: App, isEmpty: Boolean) {
    val model = app.store.networks
    val settings = app.store.settingsModel
    // With none to show, the ones he could add matter too: unread is never "none".
    val isUnread = isEmpty && settings.integrations == null
    val problem = if (model.reaches == null) model.problem else settings.integrationsFailure?.reason?.takeIf { isUnread }
    if (problem != null) {
        Said(problem, isProblem = true)
        Pill("Try again", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
            model.readAgain()
            app.refreshSettings()
        }
    } else if (isUnread || isEmpty && model.reaches == null) {
        Said("One moment")
    }
}

/** One network: signed in or not, how its drafts tell him, and what its people see of him. */
data class MessagingNetworkPage(val source: String, val label: String) : SettingsPlace {
    @Composable override fun Content(app: App) {
        ReadNetworks(app)
        SettingsFrame(app, label) { view ->
            val network = app.messagingNetworks.firstOrNull { it.source == source }
            NetworksNotRead(app, isEmpty = network == null)
            if (network == null) {
                if (app.store.networks.reaches != null && app.store.settingsModel.integrations != null) Said("Not connected", isLarge = true)
                return@SettingsFrame
            }
            PlainRow("Sign-in", network.connection, isFlagged = network.isFlagged)
            network.note?.let { Said(it, isProblem = network.isFlagged) }
            // His computer already signs in and waits for a PIN: its card shows it.
            val pin = app.thread.page?.card("fix:signed-out/$source")?.takeIf { it.isAnswerable }?.card?.signInPINRef(source)
            if (pin != null) {
                Pill("Show sign-in PIN", primary = true, Modifier.inset.padding(vertical = 4.dp)) { app.openRef(pin) }
            } else if (network.canSignInHere) {
                network.beforeConnect?.let { Said(it, isLarge = true) }
                Pill(if (network.integration?.hasStopped == true) "Reconnect" else "Connect", primary = true, Modifier.inset.padding(vertical = 4.dp)) {
                    app.openSettings(SettingsOpening(listOf(SettingsPath.ReconnectNetwork(source, label))))
                }
            }
            view.macStep("network:$source")?.let { StepRow(app, view, it) }
            network.reach?.let {
                NotificationsGroup(app, view, it)
                Signals(app, view, it)
            }
            if (network.integration?.canRemove == true) {
                val isEnabled = app.isLifeReached != false
                Pill(
                    "Remove ${network.label}",
                    primary = false,
                    Modifier.fillMaxWidth().inset.padding(top = 12.dp).alpha(if (isEnabled) 1f else 0.45f),
                ) {
                    if (isEnabled) app.pages.open(RemoveNetworkPage(source, network.label))
                }
            }
        }
    }
}

@Composable
private fun NotificationsGroup(app: App, view: SettingsView, reach: NetworkReach) {
    val settingsModel = app.store.settingsModel
    val networksModel = app.store.networks
    val isOffline = app.thread.outOfReachSince != null
    SettingsHeading("Notifications")
    val msgSetting = view.setting(SettingsMap.MESSAGE_NOTIFICATIONS)
    val msgShown = msgSetting?.let(settingsModel::shown)?.takeIf(msgSetting::isKnown)
    if (msgSetting == null || msgShown == null) {
        PlainRow("New messages", Setting.CANT_TELL)
    } else {
        val isOn = msgShown.parts[reach.source]?.isOn == true
        val detail = if (isOn) "Life notifies you of ${reach.label} messages" else "Life doesn’t notify you of ${reach.label} messages"
        SwitchRow("New messages", detail, isOn = isOn, isEnabled = !isOffline) { next ->
            settingsModel.changePart(msgSetting) { it.with(reach.source, JsonPrimitive(next)) }
        }
        Standing(app, view, msgSetting)
    }
    val now = networksModel.alerts(reach)
    if (now == null) {
        PlainRow("Drafts", Setting.CANT_TELL)
    } else {
        ChoiceSelector(
            label = "Draft notifications",
            choices = DraftAlerts.entries.map { it to it.title },
            selection = now,
            isEnabled = !isOffline,
        ) { level -> networksModel.pick(reach.source, level) }
        Said(now.note)
    }
    networksModel.refusal(reach.source)?.let { Said(it, isProblem = true) }
}

/** Each one the network carries. Every network's switch is one part of the same setting. */
@Composable
private fun Signals(app: App, view: SettingsView, reach: NetworkReach) {
    val model = app.store.settingsModel
    val carried = listOfNotNull(
        ("messaging.readReceipts" to "Send read receipts").takeIf { reach.takes.readReceipts },
        ("messaging.typing" to "Show when you’re typing").takeIf { reach.takes.typing },
    )
    SettingsHeading("What people see")
    if (carried.isEmpty()) Said("${reach.label} has no read receipt or typing settings for Life.")
    for ((key, title) in carried) {
        val setting = view.setting(key) ?: continue
        val shown = model.shown(setting)?.takeIf(setting::isKnown)
        if (shown == null) PlainRow(title, Setting.CANT_TELL)
        else SwitchRow(title, isOn = shown.parts[reach.source]?.isOn == true) { isOn ->
            model.changePart(setting) { it.with(reach.source, JsonPrimitive(isOn)) }
        }
        Standing(app, view, setting)
    }
}

internal data class RemoveNetworkPage(val source: String, val label: String) : SettingsPlace {
    @Composable
    override fun Content(app: App) {
        PageFrame(app, label) { padding ->
            RemoveNetworkContent(
                padding = padding,
                label = label,
                isOffline = app.isLifeReached == false,
                remove = {
                    val api = app.store.api() ?: throw IllegalStateException("Not connected")
                    val reply = api.removeMessagingNetwork(source)
                    app.store.networks.readAgain()
                    app.store.settingsModel.refresh()
                    reply
                },
                onCancel = { app.pages.back() },
                onDone = {
                    app.pages.back()
                    app.pages.back()
                },
            )
        }
    }
}
