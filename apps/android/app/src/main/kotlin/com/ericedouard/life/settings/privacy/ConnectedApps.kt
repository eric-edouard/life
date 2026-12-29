package com.ericedouard.life.settings.privacy

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.connection.PairingCodeRows
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.revokePairedApp
import com.ericedouard.life.ui.CopyButton
import com.ericedouard.life.ui.Pill
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import com.ericedouard.life.settings.PairedApp
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.RowButton
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.inset

/** Ending a pairing. In the app's scope: leaving the page doesn't stop it. */
class PairedApps(private val model: SettingsModel, private val scope: CoroutineScope, private val own: () -> String?) {
    /** The pairing being ended. */
    var revoking by mutableStateOf<String?>(null)
        private set
    /** Why the last one wasn't, with its pairing. */
    var refusal by mutableStateOf<Pair<String, String>?>(null)
        private set

    /** Whether it is the pairing this phone itself uses: ending it here locks him out of Life until he is at his computer. */
    fun isThisPhone(app: PairedApp) = app.client == own()

    fun revoke(app: PairedApp, view: SettingsView) = model.ask(
        view, if (isThisPhone(app)) "Revoke this phone?" else "Revoke this app?",
        when {
            isThisPhone(app) -> "This phone loses Life right away. What’s on it stays until you tap Forget."
            app.isPhone -> "It loses access right away. What’s on it stays: tap Forget on that phone, or erase it."
            else -> "It loses access right away. Pairing it again takes a new code."
        },
        "Revoke", isDestructive = true,
    ) { api ->
        revoking = app.client
        refusal = null
        scope.launch {
            val failure = try {
                api.revokePairedApp(app.client)
                null
            } catch (e: LifeError) {
                e
            }
            // What Life holds now settles it, a lost answer included.
            val now = model.refresh()
            revoking = null
            val isListed = now?.pairedApps?.any { it.client == app.client }
            val why = when {
                isListed == false -> null
                failure == null -> if (isListed == null) "Revoked. This list isn’t up to date yet." else SettingsModel.NOT_KEPT
                !failure.isLost -> failure.reason
                isListed == null -> SettingsModel.UNKNOWN
                else -> SettingsModel.NOT_KEPT
            }
            refusal = why?.let { app.client to it }
        }
    }

    /** Paired with another Life, or none. */
    fun forget() {
        refusal = null
    }
}

/** Every pairing by its app's name, in Life's order: one row for each app, however often it was paired. */
internal fun grouped(apps: List<PairedApp>): Map<String, List<PairedApp>> = apps.groupBy { it.name }

internal fun connectedAppsLine(apps: List<PairedApp>): String = when (val count = grouped(apps).size) {
    0 -> "None"
    1 -> "1 app can reach Life"
    else -> "$count apps can reach Life"
}

/** What an app is, and how often it was paired; whether this phone is one of them (`own`). */
internal fun kindOf(pairings: List<PairedApp>, own: (PairedApp) -> Boolean = { false }): String {
    val kind = if (pairings.any { it.isPhone }) "Phone" else if (pairings.any { it.agent != null }) "Agent" else "App"
    return when {
        pairings.none(own) -> if (pairings.size == 1) kind else "$kind, paired ${pairings.size} times"
        pairings.size == 1 -> "This phone"
        else -> "This phone and ${pairings.size - 1} more"
    }
}

@Composable
internal fun ConnectedAppsRows(app: App, view: SettingsView) {
    val apps = grouped(view.pairedApps)
    if (apps.isEmpty()) Said("Nothing is connected.")
    for ((name, pairings) in apps) SettingsRow(name, kindOf(pairings, app.store.pairedApps::isThisPhone)) { app.pages.open(ConnectedAppPage(name)) }
    Pill("Connect an app", primary = false, Modifier.inset.padding(vertical = 12.dp)) { app.pages.open(ConnectAppPage) }
}

/** One app: what it can reach, and the way to end each of its pairings. */
data class ConnectedAppPage(val name: String) : SettingsPlace {
    @Composable override fun Content(app: App) = SettingsFrame(app, name, ask = SettingsAsk.of(SettingsArea.Security)) { view ->
        val paired = app.store.pairedApps
        val pairings = view.pairedApps.filter { it.name == name }
        Said(
            if (pairings.isEmpty()) "No longer connected."
            else if (pairings.any { it.isPhone }) "Can use everything in Life."
            else "Can read your memory, change things and act for you. What it reads also goes to the company that runs it.",
            isLarge = true,
        )
        val others = pairings.filterNot(paired::isThisPhone)
        for (pairing in pairings) {
            val title = when {
                pairing !in others -> "This phone"
                pairings.size == 1 -> "Connected"
                others.size == 1 -> "Another pairing"
                else -> "Pairing ${others.indexOf(pairing) + 1}"
            }
            PlainRow(title, "Revoking…".takeIf { paired.revoking == pairing.client }, trailing = {
                RowButton("Revoke", if (pairings.size == 1) name else "$name, $title") {
                    if (paired.revoking == null) paired.revoke(pairing, view)
                }
            })
            paired.refusal?.takeIf { it.first == pairing.client }?.let { Said(it.second, isProblem = true) }
        }
        if (pairings.isNotEmpty()) Said(if (pairings.any { it.isPhone }) "To connect it again, pair it from your computer." else "To connect it again, you need a new code.")
    }
}

data object ConnectAppPage : SettingsPlace {
    @Composable override fun Content(app: App) =
        SettingsFrame(app, "Connect an app", ask = SettingsAsk.of(SettingsArea.Security)) { AssistantAddress(app, it) }
}

/** Where an assistant adds Life, and the code that lets it in, once. */
@Composable
internal fun AssistantAddress(app: App, view: SettingsView) {
    val address = view.connectorAddress ?: return Said("Life has no web address yet, so assistants can’t reach it.")
    Said("Add it as a connector in Claude, ChatGPT or any MCP app, then approve it with a one-use pairing code.")
    PlainRow(address, trailing = { CopyButton(address, "Copy the address") })
    PairingCodeRows(app.store::api)
}
