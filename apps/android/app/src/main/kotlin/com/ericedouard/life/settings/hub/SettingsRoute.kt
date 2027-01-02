package com.ericedouard.life.settings.hub

import com.ericedouard.life.settings.*

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.adaptive.ExperimentalMaterial3AdaptiveApi
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfoV2
import androidx.compose.material3.adaptive.layout.calculatePaneScaffoldDirective
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.CardRow
import com.ericedouard.life.onboarding.SetupRow
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingRoute
import com.ericedouard.life.pendant.PairPendantPage
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.pendant.PendantState
import com.ericedouard.life.pendant.ReportedPendant
import com.ericedouard.life.pendant.hasBluetoothLe
import com.ericedouard.life.pendant.pendantInShort
import com.ericedouard.life.pendant.pendantPlace
import com.ericedouard.life.pendant.pendantState
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import com.ericedouard.life.unlock.UnlockPage
import com.ericedouard.life.unlock.UnlockState
import com.ericedouard.life.update.HostUpdates
import com.ericedouard.life.update.UpdateRow
import com.ericedouard.life.update.updateWords
import kotlinx.coroutines.awaitCancellation
import com.ericedouard.life.settings.agents.AgentPage
import com.ericedouard.life.settings.agents.AgentsModel
import com.ericedouard.life.settings.privacy.BACKUP
import com.ericedouard.life.settings.privacy.BackupKeyRows
import com.ericedouard.life.settings.privacy.BackupPage
import com.ericedouard.life.settings.privacy.HistoryPage
import com.ericedouard.life.settings.privacy.OtherSourcesPage
import com.ericedouard.life.settings.privacy.ProfilePage
import com.ericedouard.life.settings.privacy.SharedWithPage
import com.ericedouard.life.settings.networks.ChatFilterPage
import com.ericedouard.life.settings.networks.MessagingNetworkPage
import com.ericedouard.life.settings.phone.NotificationWordingPage
import com.ericedouard.life.computerState
import com.ericedouard.life.isLifeReached
import com.ericedouard.life.settings.ai.AccountShare
import com.ericedouard.life.settings.ai.shares

/** A card displayed on Settings home. */
internal data class SettingsHomeCard(val title: String, val subtitle: String, val path: SettingsPath)

/** The Preferences card on Settings home (`SettingsHome.swift`). */
internal val SETTINGS_HOME_PREFERENCES_CARD = SettingsHomeCard(
    title = "Preferences",
    subtitle = "Personality and replies",
    path = SettingsPath.Preferences,
)

/** Settings' first page: what needs him, one card in place of the title, or whether all is well; then the areas. */
data object SettingsPage : SettingsPlace {
    override val openedNoteName: String = "settings"
    override val isList get() = true

    @Composable override fun Content(app: App) {
        val pairing by app.store.pairing.status.collectAsStateWithLifecycle()
        if (pairing.life == null) {
            PageFrame(app, "Settings") { padding ->
                SettingsColumn(padding) {
                    val isUnread = Half.Life in pairing.unread
                    Said(if (isUnread) pairing.unreadWords(Half.Life) else "Pair this phone with Life to change its settings.", isLarge = true)
                    Pill(if (isUnread) "Pair again" else "Pair with Life", primary = true, Modifier.inset) { app.pages.open(PairPage) }
                }
            }
        } else {
            Home(app)
        }
    }
}

/** What this phone is paired with, and the ways to pair it. */
data object PairPage : Page {
    @Composable override fun Content(app: App) = PageFrame(app, "Pairing") { padding ->
        ScrollingColumn(padding) {
            PairingRoute(app.store.pairing, app.pairing, app::offerPairing, close = { app.pages.closeAll(Tab.Life) })
            val pairing by app.store.pairing.status.collectAsStateWithLifecycle()
            if (pairing.life == null) {
                BackupKeyRows(app)
            }
        }
    }
}

@Composable
private fun Home(app: App) {
    val model = app.store.settingsModel
    // Until all three ended since the page came to the front: what was read before then may be old.
    var isReading by remember { mutableStateOf(true) }
    WhileInFront {
        try {
            readHome(model, app.hostUpdates, app.store.agents)
            isReading = false
            awaitCancellation()
        } finally {
            isReading = true
        }
    }
    val state = pendantState(app)
    val place = pendantPlace(app)
    val isElsewhere = place is ReportedPendant.Place.Elsewhere
    val context = LocalContext.current
    val hasBle = remember(context) { context.hasBluetoothLe() }
    val pendant = pendantInShort(app)
    val isPushed = remember { app.store.pushToken.isKnownToGoogle() }
    PageFrame(app, "Settings", field = if (isAskBeside(app)) null else { { AskForChange(app, SettingsAsk.home) } }) { padding ->
        SettingsColumn(padding) {
            val view = model.view
            val facts = settingsFacts(app)
            val needs = needsNow(app, facts)
            // Broken by its card in the thread, and by no alert here. What was said before the computer went away may no longer be so.
            val page = app.thread.page.takeUnless { facts.isOutOfReach }
            val broken = SettingsAlert.unsaid(page?.brokenSetup.orEmpty().map { it.ref }, needs.all).mapNotNull { page?.card(it) }
            if (needs.alerts.isNotEmpty() || needs.setup != null) {
                NeedsHim(app, facts, needs)
            } else if (broken.isEmpty()) {
                facts.homeTitle(needs, isReading, app.hostUpdates)?.let { (calm, line) ->
                    BasicText(calm, Modifier.inset.padding(vertical = 8.dp).semantics { heading() }, style = title(Brand.current.ink))
                    line?.let { Said(it, isLarge = true) }
                }
            }
            if (view == null && model.failure != null) BackupKeyRows(app)
            // Under what needs him, which leads: an update stopped nothing that worked, so it is no `SettingsAlert`.
            Box(Modifier.inset) {
                UpdateRow(
                    updates = app.hostUpdates,
                    hasNewVersion = app.hasNewVersion,
                    offeredVersion = app.laterVersion.offered,
                    headline = updateWords(app).headline,
                    appScope = app.store.scope,
                    onOpenUpdates = { app.pages.open(SettingsPathPage(SettingsPath.Updates)) },
                )
            }
            // The rest of what is broken, each opening its fix, and setup left to finish: the thread's one line leads here.
            Column(Modifier.inset, Arrangement.spacedBy(8.dp)) {
                broken.forEach { item ->
                    CardRow(item, app.store.answers) { item.card?.let(app::openFix) ?: app.pages.open(CardPage(item.ref)) }
                }
                SetupRow(app.setup, needsUnlockPassword = app.store.unlockStore.state(view) is UnlockState.NoPassword)
            }
            val marked = needs.alerts.firstOrNull()?.thing
            for (area in SettingsArea.entries) {
                if (area == SettingsArea.Pendant && state == PendantState.None && !isElsewhere) continue
                val line = when (area) {
                    SettingsArea.Pendant -> when {
                        place is ReportedPendant.Place.Elsewhere -> place.reported.linkedLine(ReportedPendant.Viewer.Android)
                        state == PendantState.Paired -> pendant.words
                        else -> "Pair a pendant"
                    }
                    SettingsArea.Computer -> app.computerState.line(app.isLifeReached)
                    SettingsArea.Automation -> automationHomeLine(view?.automation?.title, app.store.agents.work)
                    SettingsArea.AiUsage -> view?.let { AccountShare.line(app.shares(it)) ?: it.homeLine(area, model::shown) }
                    SettingsArea.Privacy -> view?.let { it.privacySummary(app.store.agents.view, isPushed, model::shown) ?: it.homeLine(area, model::shown) }
                    SettingsArea.Security -> view?.let { "Voice, lock, apps" }
                    else -> view?.homeLine(area, model::shown)
                }
                val isMarked = marked == area && (area != SettingsArea.Pendant || state == PendantState.Paired)
                val openArea = { app.openSettings(SettingsOpening(listOf(SettingsPath.Area(area)))) }
                PlainRow(
                    area.title,
                    line,
                    Modifier.then(
                        if (isMarked) Modifier.semantics { contentDescription = "${area.title}, needs you" } else Modifier,
                    ).clickable(role = Role.Button, onClick = openArea),
                    isFlagged = area == SettingsArea.Pendant && state == PendantState.Paired && pendant.needsHim,
                    trailing = if (isMarked) {
                        { Box(Modifier.size(8.dp).background(Brand.current.flag, CircleShape)) }
                    } else null,
                )
                if (area == SettingsArea.Security) {
                    PlainRow(
                        "Your Vault",
                        "Logins and cards",
                        Modifier.testTag("settings.vault").clickable(role = Role.Button) {
                            app.openSettings(SettingsOpening(listOf(SettingsPath.Vault)))
                        },
                    )
                }
                if (area == SettingsArea.Computer && showsAddPendantRow(state, isElsewhere = isElsewhere, hasBle = hasBle)) {
                    PlainRow(
                        "Pair a pendant",
                        null,
                        Modifier.clickable(role = Role.Button) { app.pages.open(PairPendantPage) },
                    )
                }
            }
            val plugins = view?.plugins.orEmpty()
            if (plugins.isNotEmpty()) {
                val pluginsLine = plugins.joinToString(", ") { it.name }
                SettingsRow(app, SettingsPath.Plugins, "Plugins", pluginsLine)
            }
            SettingsRow(
                app,
                SETTINGS_HOME_PREFERENCES_CARD.path,
                SETTINGS_HOME_PREFERENCES_CARD.title,
                SETTINGS_HOME_PREFERENCES_CARD.subtitle,
            )
            SettingsRow(app, SettingsPath.All, "All settings", "A to Z")
            SettingsRow("Licences", "Work by others in this app") { app.pages.open(LicencesPage) }
        }
    }
}

internal fun showsAddPendantRow(
    state: PendantState,
    isElsewhere: Boolean,
    hasBle: Boolean,
): Boolean = state == PendantState.None && !isElsewhere && hasBle

/** Every read the first page's title rests on, the update's too: without it "All good" shows before a failed one is heard. */
internal suspend fun readHome(model: SettingsModel, updates: HostUpdates, agents: AgentsModel? = null) {
    model.refresh()
    model.refreshIntegrations()
    updates.refresh()
    agents?.refresh()
    agents?.refreshWork()
}

/**
 * The title when no card and nothing broken leads; null under a failed update, whose row says it. An update's read that got
 * no answer leaves "All good" unsaid. A phone paired by typed code is answered 403 ("phone only"): that is an answer, not
 * a silence, so its title stands on the other reads.
 */
internal fun SettingsFacts.homeTitle(needs: SettingsNeeds, isReading: Boolean, updates: HostUpdates): Pair<String, String?>? =
    if (updates.hasFailed) null else copy(hasFailedRead = hasFailedRead || updates.silentFor != null).calm(needs, isReading)

/** Whether a page of Settings shows at the home's side, on a wide window: each has its own "Ask for any change". */
@OptIn(ExperimentalMaterial3AdaptiveApi::class)
@Composable
private fun isAskBeside(app: App): Boolean =
    app.pages.top.page.let { it is SettingsPlace && it != SettingsPage } && calculatePaneScaffoldDirective(currentWindowAdaptiveInfoV2()).maxHorizontalPartitions > 1

/** One setting, or a few read as one, on a page of their own. */
data class SettingDetailPage(val title: String, val keys: List<String>) : SettingsPlace {
    override val isDetail: Boolean get() = true
    @Composable override fun Content(app: App) = SettingsFrame(app, title, ask = askOf(app.store.settingsModel.view)) { view ->
        val settings = keys.mapNotNull(view::setting)
        settings.forEach { SettingEditorOf(app, view, it, isNamed = settings.size > 1) }
        if (settings.isEmpty()) Said("Your computer doesn’t have this setting.")
        keys.singleOrNull()?.let { SkipSetupStep(app, Landing.Page(SettingsPath.Value(it))) }
    }

    private fun askOf(view: SettingsView?): SettingsAsk =
        keys.firstNotNullOfOrNull { view?.setting(it) }?.let { SettingsAsk.of(SettingsMap.home(it.key, it.section).inArea) } ?: SettingsAsk.home
}

/** Any other page Settings pushes, by its path. */
data class SettingsPathPage(override val path: SettingsPath) : SettingsPlace, SettingsPathOwner {
    @Composable override fun Content(app: App) = SettingsPathContent(app, path)
}

/** The page one path opens. `labelOf` names a setting by its key. */
internal fun settingsPageOf(path: SettingsPath, labelOf: (String) -> String): Page = when (path) {
    SettingsPath.Phone(PhonePage.Pair) -> PairPage
    // Android keeps no recordings to export: what this phone holds of a backup is its key, on Backup.
    SettingsPath.Phone(PhonePage.PhoneBackup) -> BackupPage
    // One page, from Settings, a link or its button over the tabs.
    SettingsPath.Area(SettingsArea.Pendant) -> PendantPage
    SettingsPath.Value(SettingsMap.NOTIFICATION_WORDING) -> NotificationWordingPage
    SettingsPath.Value(SettingsMap.NIGHTLY_REPORT) -> ComputerAlertsPage
    is SettingsPath.MessagingNetwork -> MessagingNetworkPage(path.source, NetworkName.of(path.source))
    SettingsPath.OtherSources -> OtherSourcesPage
    is SettingsPath.Agent -> AgentPage(path.id)
    is SettingsPath.ChatFilter -> ChatFilterPage(path.id)
    is SettingsPath.SharedWith -> SharedWithPage(path.id)
    is SettingsPath.Profile -> ProfilePage(path.part)
    is SettingsPath.Value ->
        if (path.key == "backfillFrom") HistoryPage else SettingDetailPage(labelOf(path.key), listOf(path.key))
    else -> SettingsPathPage(path)
}

/** What a tap or a link leads to, over the page he is on. */
internal fun openSettingsHub(app: App, opening: SettingsOpening) {
    val labelOf = { key: String -> app.store.settingsModel.view?.setting(key)?.label.orEmpty() }
    opening.path.forEach { app.pages.open(settingsPageOf(it, labelOf)) }
    when (val sheet = opening.sheet) {
        is SettingsSheet.Detail -> app.pages.open(SettingDetailPage(sheet.title, sheet.keys))
        is SettingsSheet.Own -> app.pages.open(
            when (sheet.key) {
                BACKUP -> BackupPage
                SettingsMap.UNLOCK_FROM_PHONE -> UnlockPage
                else -> SettingDetailPage(labelOf(sheet.key), listOf(sheet.key))
            },
        )
        null -> {}
    }
}

/** Automation tile line on Settings home: prefers the real active task title from [AgentWork], else the automation mode (`#5504`). */
fun automationHomeLine(automationTitle: String?, work: com.ericedouard.life.settings.agents.AgentWork?): String? {
    val running = work?.running.orEmpty()
    val first = running.firstOrNull { it.title.isNotBlank() }
    if (first != null) {
        return if (running.size > 1) "${first.title} · +${running.size - 1}" else first.title
    }
    return automationTitle
}

/** Everyone on Privacy's map counted; a count Life can't be sure of is not given (the iPhone's `sharing`). */
fun SettingsView.privacySummary(
    agents: com.ericedouard.life.settings.agents.RegisteredAgents?,
    isPushed: Boolean,
    shown: (Setting) -> kotlinx.serialization.json.JsonElement?,
): String? {
    if (agents == null) return null
    val shared = com.ericedouard.life.settings.privacy.DataRecipient.all(this, agents, isPushed, shown)
    if (shared.unknown.isNotEmpty()) return "Partly unknown"
    return if (shared.recipients.size == 1) "1 service gets data" else "${shared.recipients.size} services get data"
}

/** What others made that this app carries for the Omi's update, and on which terms (`NOTICE`). */
data object LicencesPage : Page {
    @Composable override fun Content(app: App) = PageFrame(app, "Licences") { padding ->
        val resources = LocalResources.current
        val words = remember { resources.openRawResource(R.raw.licences).use { it.readBytes() }.decodeToString() }
        ScrollingColumn(padding) { BasicText(words, style = small(Brand.current.ink)) }
    }
}
