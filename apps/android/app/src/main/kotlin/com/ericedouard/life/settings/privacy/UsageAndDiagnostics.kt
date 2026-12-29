package com.ericedouard.life.settings.privacy

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.ui.Pill
import kotlinx.serialization.json.JsonElement
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingLine
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsAskPage
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.TryAgain
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn

/** One of the switches of what Life's developer receives, in plain words: what it is, and what goes once it is on. */
private class Report(val caption: String, val shared: String, /** Made up. */ val example: String?)

private val reports = mapOf(
    "reporting.diagnostics" to Report("Crashes and what kind of error", "Kinds of errors", "Sync failed, twice"),
    "reporting.analytics" to Report("When you ask or search, never the words", "Which features you use", null),
    "reporting.setup" to Report("Which step works or stalls", "How setup went", "Setup finished in 9 minutes"),
)

/** What goes to Life's developer now, and a made-up report of each kind; nothing while every switch is off. A switch
 * Life can't tell is not in it: its own row says so. */
internal fun sharedWithDeveloper(view: SettingsView, shown: (Setting) -> JsonElement?): Pair<List<String>, List<String>> {
    val on = SettingsMap.reports.mapNotNull(view::setting)
        .filter { setting -> shown(setting)?.takeIf(setting::isKnown)?.isOn == true }.mapNotNull { reports[it.key] }
    if (on.isEmpty()) return emptyList<String>() to emptyList()
    return on.map { it.shared } + "Your internet address and a random ID" to on.mapNotNull { it.example }
}

/** Three switches, what they send now, what never goes, and a problem report he reads before he sends it. */
@Composable
internal fun DiagnosticsRows(app: App, view: SettingsView) {
    val settings = SettingsMap.reports.mapNotNull(view::setting)
    if (settings.isEmpty()) {
        Said("Life can’t say what it shares now.")
        TryAgain(app, "Check again")
    }
    settings.forEach { SettingLine(app, view, it, reports[it.key]?.caption) }
    val (shared, examples) = sharedWithDeveloper(view, app.store.settingsModel::shown)
    if (shared.isNotEmpty()) {
        Said("Earlier versions turned these switches on automatically. Reports go to Life’s developer through PostHog EU, which sees your IP address and a random ID per switch.")
        SettingsHeading("Shared now")
    }
    Received(shared, "Names, messages, recordings")
    if (examples.isNotEmpty()) Said(examples.joinToString(prefix = if (examples.size == 1) "Example: " else "Examples: ") { "“$it”" })
    Pill("Send a problem report", primary = false, Modifier.inset.padding(vertical = 12.dp)) { app.pages.open(SettingsAskPage(SettingsAsk.problemReport)) }
}
