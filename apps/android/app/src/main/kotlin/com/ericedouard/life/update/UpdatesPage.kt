package com.ericedouard.life.update

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import com.ericedouard.life.App
import com.ericedouard.life.update.HostUpdate.Action
import com.ericedouard.life.settings.AskForChange
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingLine
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Line
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.title
import kotlinx.coroutines.launch

/** The computer's update and the phone's: where each is, and the one thing to do about it. It follows the computer while
 * it is in front, whether Life's settings can be read or not. */
@Composable
internal fun UpdatesPage(app: App) {
    val updates = app.hostUpdates
    val model = app.store.settingsModel
    WhileInFront { model.refresh() }
    WhileInFront { updates.follow() }
    PageFrame(app, "Updates", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Computer)) }) { padding ->
        SettingsColumn(padding) {
            Where(app)
            Steps(updates)
            Choices(app)
            updates.status?.takeIf { !updates.isUnderWay && !it.hasFailed && it.target != null }?.let { Notes(it) }
            Versions(updates)
            val switches = SettingsMap.updates.mapNotNull { model.view?.setting(it) }
            if (switches.isNotEmpty()) SettingsHeading("By itself")
            switches.forEach { SettingLine(app, model.view!!, it) }
        }
    }
}

@Composable
private fun Where(app: App) {
    val brand = Brand.current
    val updates = app.hostUpdates
    val words = updateWords(app)
    if (updates.isNews) LaunchedEffect(updates) { updates.seen() }
    updates.turnOfTwo?.let { Said(it) }
    BasicText(
        words.headline, Modifier.inset.padding(vertical = 6.dp).semantics { heading(); liveRegion = LiveRegionMode.Polite }, style = title(brand.ink),
    )
    Said(words.detail, isProblem = words.isProblem, isLarge = true)
    if (!updates.isUnderWay && updates.hasAnswered) updates.notice?.let { Said(it, isProblem = true) }
}

@Composable
internal fun updateWords(app: App): UpdateWords {
    val network by app.store.network.network.collectAsStateWithLifecycle()
    val model = app.store.settingsModel
    val areChecksOn = model.view?.setting(SettingsMap.UPDATE_CHECKS)?.let { setting -> model.shown(setting)?.takeIf(setting::isKnown)?.isOn }
    return app.hostUpdates.words(hasNetwork = network != null, areChecksOn, app.laterVersion.offered)
}

/** Every step in order, and a bar only when the computer said out of how much; or the clicks left at the computer. */
@Composable
private fun Steps(updates: HostUpdates) {
    val brand = Brand.current
    val status = updates.status ?: return
    if (updates.isAcceptedThere) {
        Column(Modifier.inset.padding(vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
            clicksOn(status.platform).forEachIndexed { index, words -> BasicText("${index + 1}. $words", style = body(brand.ink)) }
        }
    }
    val current = updates.step ?: return
    status.measure?.let { (done, words) ->
        LinearProgressIndicator({ done }, Modifier.inset.padding(top = 8.dp).fillMaxWidth(), color = brand.ink, trackColor = brand.tint)
        Said(words)
    }
    Column(Modifier.inset.padding(vertical = 8.dp), Arrangement.spacedBy(12.dp)) {
        for (step in HostUpdates.Step.entries) when {
            step < current -> Line(step.words, brand.ok, "Done")
            step > current -> Line(step.words, brand.tint, "Not yet")
            else -> Line(step.words, brand.ink, if (updates.waitsForClick) "Waiting for you" else "Now")
        }
    }
}

/** What he may do now, and nothing else: an update under way follows itself. */
@Composable
private fun Choices(app: App) {
    val updates = app.hostUpdates
    val status = updates.status

    @Composable
    fun choice(words: String, action: Action, isPrimary: Boolean) {
        if (status != null && updates.allows(action, status)) {
            Pill(words, isPrimary, Modifier.inset.padding(vertical = 4.dp).fillMaxWidth()) {
                if (action == Action.Retry) app.store.reportUiFailure("updates", "retry")
                app.store.scope.launch { updates.choose(action, status) }
            }
        }
    }
    androidx.compose.runtime.LaunchedEffect(updates.hasFailed, updates.isUnderWay) {
        if (updates.hasFailed) app.store.reportUiFailure("updates", "shown")
        else if (!updates.isUnderWay) app.store.uiFailures.clear("updates")
    }
    if (app.hasNewVersion) Box(Modifier.inset.padding(vertical = 8.dp)) { NewVersion(app.laterVersion.offered, updates.isPhonesTurn) }
    when {
        updates.isUnderWay -> {}
        updates.hasFailed -> {
            choice("Try again", Action.Retry, isPrimary = true)
            choice("Skip this version", Action.Skip, isPrimary = false)
        }
        // The computer's comes after the phone's, unless he put it off: then it waits for him beside it.
        updates.isPhonesTurn && status?.isDeferred != true -> {}
        updates.canAccept -> {
            choice(if (!updates.phoneNeedsUpdate) "Update" else "Update ${updates.device}", Action.Update, isPrimary = !updates.isPhonesTurn)
            if (status?.isDeferred == false) choice("Later", Action.Later, isPrimary = false)
        }
        status != null && !updates.isLooking && updates.allows(Action.Check, status) ->
            Pill("Check for updates", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                app.viewModelScope.launch {
                    updates.check()
                    app.laterVersion.read()
                }
            }
    }
}

@Composable
private fun Notes(status: HostUpdate) {
    val notes = status.notes?.trim().orEmpty()
    if (notes.isEmpty()) return
    var isWhole by rememberSaveable(status.target) { mutableStateOf(false) }
    val short = remember(notes) { notes.split(Regex("\\s+")).joinToString(" ") }
    SettingsHeading("What’s new")
    SelectionContainer(Modifier.inset.padding(vertical = 6.dp)) {
        BasicText(if (isWhole) notes else if (short.length > SHORT_NOTES) short.take(SHORT_NOTES) + "…" else short, style = body(Brand.current.ink))
    }
    if (short.length > SHORT_NOTES) {
        Pill(if (isWhole) "Show less" else "Show more", primary = false, Modifier.inset.padding(vertical = 4.dp)) { isWhole = !isWhole }
    }
}

@Composable
private fun Versions(updates: HostUpdates) {
    val brand = Brand.current
    val context = LocalContext.current
    val installed = remember(context) { installedVersion(context) }
    SettingsHeading("Versions")
    Column(Modifier.inset.padding(vertical = 8.dp), Arrangement.spacedBy(12.dp)) {
        // In the middle of an update its version is about to change: the steps say where it is.
        Line(if (updates.device == "PC") "PC" else "Computer", brand.muted, if (updates.isUnderWay) "Updating" else updates.version ?: "Unknown")
        Line("This phone", brand.muted, installed ?: "Development build")
    }
}

private const val SHORT_NOTES = 160
