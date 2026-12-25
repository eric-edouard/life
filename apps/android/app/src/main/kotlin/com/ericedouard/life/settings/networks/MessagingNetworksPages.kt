package com.ericedouard.life.settings.networks

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.answers.signInPINRef
import com.ericedouard.life.ui.Pill
import kotlinx.serialization.json.JsonPrimitive
import com.ericedouard.life.settings.ChoiceRow
import com.ericedouard.life.settings.Landing
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsHeading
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

private val App.messagingNetworks get() = MessagingNetwork.all(store.networks.reaches.orEmpty(), store.settingsModel.integrations)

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
    SettingsFrame(app, "Messaging networks", "Which apps can Life read and answer in?") {
        val networks = app.messagingNetworks
        NetworksNotRead(app, isEmpty = networks.isEmpty())
        if (networks.isEmpty() && model.reaches != null && app.store.settingsModel.integrations != null) Said("None yet.", isLarge = true)
        for (network in networks) {
            SettingsRow(network.label, network.detail(network.reach?.let(model::alerts)), network.isFlagged) {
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
    val problem = model.problem
    if (problem != null && model.reaches == null) {
        Said(problem, isProblem = true)
        Pill("Try again", primary = false, Modifier.inset.padding(vertical = 4.dp), onClick = model::readAgain)
    } else if (isEmpty && model.reaches == null) {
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
                if (app.store.networks.reaches != null) Said("Not connected", isLarge = true)
                return@SettingsFrame
            }
            PlainRow("Sign-in", network.connection, isFlagged = network.isFlagged)
            network.note?.let { Said(it, isProblem = network.isFlagged) }
            // His computer already signs in and waits for a PIN: its card shows it.
            val pin = app.thread.page?.card("fix:signed-out/$source")?.takeIf { it.isAnswerable }?.card?.signInPINRef(source)
            if (pin != null) {
                Pill("Show sign-in PIN", primary = true, Modifier.inset.padding(vertical = 4.dp)) { app.openRef(pin) }
            } else if (network.canSignInHere) {
                if (signsInOnItsSite(source)) Said("$label signs in on its own site, which isn’t on Android yet: you finish on your computer.")
                Pill(if (network.integration?.hasStopped == true) "Reconnect" else "Connect", primary = true, Modifier.inset.padding(vertical = 4.dp)) {
                    app.openSettings(SettingsOpening(listOf(SettingsPath.ReconnectNetwork(source, label))))
                }
            }
            view.macStep("network:$source")?.let { StepRow(app, view, it) }
            network.reach?.let {
                Alerts(app.store.networks, it)
                Signals(app, view, it)
            }
        }
    }
}

@Composable
private fun Alerts(model: NetworksModel, reach: NetworkReach) {
    val now = model.alerts(reach)
    SettingsHeading("Draft notifications")
    if (now == null) Said(Setting.CANT_TELL)
    Column(Modifier.selectableGroup()) {
        DraftAlerts.entries.forEach { level -> ChoiceRow(level.title, level == now, level.note) { model.pick(reach.source, level) } }
    }
    model.refusal(reach.source)?.let { Said(it, isProblem = true) }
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
