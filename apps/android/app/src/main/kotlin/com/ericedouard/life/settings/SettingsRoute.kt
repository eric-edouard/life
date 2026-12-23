package com.ericedouard.life.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.CardRow
import com.ericedouard.life.onboarding.SetupRow
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingRoute
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.pendant.pendantInShort
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.title
import com.ericedouard.life.update.NewVersion

/** Settings' first page: whether all is well, the one thing that needs him, and the areas. */
data object SettingsPage : SettingsPlace {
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
        ScrollingColumn(padding) { PairingRoute(app.store.pairing, app.pairing, app::offerPairing, close = { app.pages.closeAll(Tab.Life) }) }
    }
}

@Composable
private fun Home(app: App) {
    val model = app.store.settingsModel
    // Whether both were asked for: until then nothing is unknown, only on its way.
    var isReading by remember { mutableStateOf(true) }
    WhileInFront {
        model.refresh()
        model.refreshIntegrations()
        isReading = false
    }
    val pendant = pendantInShort(app)
    PageFrame(app, "Settings", field = if (isAskBeside(app)) null else { { AskForChange(app, SettingsAsk.home) } }) { padding ->
        SettingsColumn(padding) {
            if (app.laterVersion.offered != null) Box(Modifier.inset) { NewVersion(app) }
            val view = model.view
            // What was read stands while Life is out of reach: that comes first.
            val outOfReach = app.thread.outOfReachSince?.let { app.thread.problem ?: model.problem }
                ?: model.problem.takeIf { view == null }
            val problem = SettingsProblem.first(outOfReach, view, model.integrations)
            BasicText(
                problem?.title ?: SettingsProblem.calmTitle(view, model.integrations, isReading),
                Modifier.inset.padding(vertical = 8.dp).semantics { heading() }, style = title(Brand.current.ink),
            )
            problem?.let {
                Said(it.why, isLarge = true)
                when (val fix = it.fix) {
                    is SettingsProblem.Fix.OnComputer -> OnComputer(app, fix.step, fix.button, isPrimary = true)
                    is SettingsProblem.Fix.Page -> if (fix.path.isBuilt) {
                        Pill(fix.button, primary = true, Modifier.inset.padding(vertical = 4.dp)) { app.openSettings(SettingsOpening(listOf(fix.path))) }
                    }
                    null -> TryAgain(app, "Try again")
                }
                if (it.kind == SettingsProblem.Kind.OutOfReach) {
                    SettingsRow(app, SettingsPath.Phone(PhonePage.Connection), "Connection", "How this phone reaches Life")
                }
            }
            // All that is broken, each opening its fix, and setup left to finish: the thread's one line leads here.
            val page = app.thread.page
            Column(Modifier.inset, Arrangement.spacedBy(8.dp)) {
                page?.brokenSetup.orEmpty().mapNotNull { page?.card(it.ref) }.forEach { CardRow(it, app.store.answers) { app.pages.open(CardPage(it.ref)) } }
                SetupRow(app.setup)
            }
            for (area in SettingsArea.entries) {
                val line = when (area) {
                    SettingsArea.Pendant -> pendant.words
                    SettingsArea.Computer -> app.computerState.line(app.isLifeReached)
                    else -> view?.homeLine(area, model::shown)
                }
                // What the pendant needs is done on its own page, not in its settings.
                if (area == SettingsArea.Pendant && pendant.needsHim) SettingsRow(area.title, line, isFlagged = true) { app.pages.open(PendantPage) }
                else SettingsRow(app, SettingsPath.Area(area), area.title, line)
            }
            SettingsRow(app, SettingsPath.All, "All settings", "A to Z")
        }
    }
}

/** Whether a page of Settings shows at the home's side, on a wide window: each has its own "Ask for any change". */
@OptIn(ExperimentalMaterial3AdaptiveApi::class)
@Composable
private fun isAskBeside(app: App): Boolean =
    app.pages.top.page.let { it is SettingsPlace && it != SettingsPage } && calculatePaneScaffoldDirective(currentWindowAdaptiveInfoV2()).maxHorizontalPartitions > 1

/** One setting, or a few read as one, on a page of their own. */
data class SettingDetailPage(val title: String, val keys: List<String>) : SettingsPlace {
    @Composable override fun Content(app: App) = SettingsFrame(app, title, ask = askOf(app.store.settingsModel.view)) { view ->
        val settings = keys.mapNotNull(view::setting)
        settings.forEach { SettingEditorOf(app, view, it, isNamed = settings.size > 1) }
        if (settings.isEmpty()) Said("Your computer doesn’t have this setting.")
    }

    private fun askOf(view: SettingsView?): SettingsAsk =
        keys.firstNotNullOfOrNull { view?.setting(it) }?.let { SettingsAsk.of(SettingsMap.home(it.key, it.section).inArea) } ?: SettingsAsk.home
}

/** Any other page Settings pushes, by its path. */
data class SettingsPathPage(val path: SettingsPath) : SettingsPlace {
    @Composable override fun Content(app: App) = SettingsPathContent(app, path)
}

/** What a tap or a link leads to, over the page he is on. */
fun App.openSettings(opening: SettingsOpening) {
    opening.path.forEach {
        pages.open(
            when (it) {
                SettingsPath.Phone(PhonePage.Pair) -> PairPage
                SettingsPath.Value(SettingsMap.NOTIFICATION_WORDING) -> NotificationWordingPage
                is SettingsPath.Value -> SettingDetailPage(store.settingsModel.view?.setting(it.key)?.label.orEmpty(), listOf(it.key))
                else -> SettingsPathPage(it)
            },
        )
    }
    when (val sheet = opening.sheet) {
        is SettingsSheet.Detail -> pages.open(SettingDetailPage(sheet.title, sheet.keys))
        is SettingsSheet.Own -> pages.open(SettingDetailPage(store.settingsModel.view?.setting(sheet.key)?.label.orEmpty(), listOf(sheet.key)))
        null -> {}
    }
}
