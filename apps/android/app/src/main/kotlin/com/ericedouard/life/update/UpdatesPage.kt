package com.ericedouard.life.update

import android.content.Intent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import com.ericedouard.life.App
import com.ericedouard.life.settings.AskForChange
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingLine
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsPathOwner
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.hub.SettingsPathPage
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.phone.ComputerState
import com.ericedouard.life.settings.phone.LaptopPicture
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Line
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import com.ericedouard.life.update.HostUpdate.Action
import com.ericedouard.life.update.HostUpdate.Phase
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/** Unified Updates page matching iPhone (Variant B pick of 26 Dec 2026): live status, 3-step progress, clean notes,
 * device versions, and update switches in one place. */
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
            TenMinuteChecks(updates)
            Choices(app)
            updates.status?.takeIf { !updates.isUnderWay && !it.hasFailed && it.target != null }?.let { Notes(it) }
            Versions(updates, model.view?.hostComputer)
            val areChecksOff = model.view?.setting(SettingsMap.UPDATE_CHECKS)?.let { model.shown(it)?.isOn } == false
            val switches = SettingsMap.updates.filterNot { it == SettingsMap.UPDATE_DOWNLOADS && areChecksOff }
                .mapNotNull { model.view?.setting(it) }
            switches.forEach { SettingLine(app, model.view!!, it) }
        }
    }
}

@Composable
private fun Where(app: App) {
    val brand = Brand.current
    val updates = app.hostUpdates
    val network by app.store.network.network.collectAsStateWithLifecycle()
    val hasNetwork = network != null
    val words = updateWords(app)
    val lifecycleOwner = LocalLifecycleOwner.current
    val lifecycleState by lifecycleOwner.lifecycle.currentStateFlow.collectAsStateWithLifecycle()
    val isInFront = (app.pages.top.page as? SettingsPathOwner)?.path == SettingsPath.Updates
    val supersededFailure = updates.renderedFailure(hasNetwork)?.takeIf { !it.isLive }
    val displayedFailureKey = updates.displayedFailureKey(
        hasNetwork = hasNetwork,
        isResumed = lifecycleState.isAtLeast(Lifecycle.State.RESUMED),
        isInFront = isInFront,
    )
    LaunchedEffect(displayedFailureKey) {
        displayedFailureKey?.let(updates::markFailureSeen)
    }
    if (updates.isNews) LaunchedEffect(updates) { updates.seen() }
    updates.turnOfTwo?.let { Said(it) }
    BasicText(
        words.headline, Modifier.inset.padding(vertical = 6.dp).semantics { heading(); liveRegion = LiveRegionMode.Polite }, style = title(brand.ink),
    )
    Said(words.detail, isProblem = words.isProblem, isLarge = true)
    updates.notice?.takeIf { it.isNotBlank() && it != words.detail }?.let { Said(it, isProblem = false) }
    supersededFailure?.let { last ->
        val lastWords = failureWords(last)
        Column(Modifier.inset.padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            BasicText(lastWords.headline, style = heading(brand.flag))
            BasicText(lastWords.detail, style = small(brand.muted))
        }
    }
}

@Composable
internal fun updateWords(app: App): UpdateWords {
    val network by app.store.network.network.collectAsStateWithLifecycle()
    val model = app.store.settingsModel
    val areChecksOn = model.view?.setting(SettingsMap.UPDATE_CHECKS)?.let { setting -> model.shown(setting)?.takeIf(setting::isKnown)?.isOn }
    return app.hostUpdates.words(hasNetwork = network != null, areChecksOn, app.laterVersion.offered)
}

/** Three calm steps (Download, Install and restart, Check your data) plus honest byte progress while downloading. */
@Composable
private fun Steps(updates: HostUpdates) {
    val brand = Brand.current
    val status = updates.status ?: return
    if (updates.isAcceptedThere) {
        Column(Modifier.inset.padding(vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
            clicksOn(status.platform).forEachIndexed { index, words -> BasicText("${index + 1}. $words", style = body(brand.ink)) }
        }
    }
    if (updates.isSilentTenMinutes) return
    val currentStep = updates.step ?: return
    val currentIndex = when (currentStep) {
        HostUpdates.Step.Download -> 0
        HostUpdates.Step.Install -> 1
        HostUpdates.Step.Data, HostUpdates.Step.Check -> 2
    }
    status.measure?.let { (done, words) ->
        LinearProgressIndicator({ done }, Modifier.inset.padding(top = 8.dp).fillMaxWidth(), color = brand.ink, trackColor = brand.tint)
        Said(words)
    }
    val needsPerson = status.phase == Phase.Waiting && (status.reason == "ownerStep" || status.reason == "recoveryKey")
    val labels = listOf("Download", "Install and restart", "Check your data")
    Column(Modifier.inset.padding(vertical = 8.dp), Arrangement.spacedBy(12.dp)) {
        labels.forEachIndexed { index, label ->
            when {
                index < currentIndex -> Line(label, brand.ok, "Done")
                index > currentIndex -> Line(label, brand.tint, "Not yet")
                else -> Line(label, brand.ink, if (updates.waitsForClick || needsPerson) "Waiting for you" else "Now")
            }
        }
    }
}

@Composable
private fun TenMinuteChecks(updates: HostUpdates) {
    if (!updates.isUnderWay || !updates.isSilentTenMinutes) return
    val brand = Brand.current
    Column(Modifier.inset.padding(vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
        listOf("Is your computer on and awake?", "Is it online?", "Is Life open there?").forEach { check ->
            BasicText(check, style = body(brand.ink))
        }
    }
}

/** What he may do now: Update/Later, Try again/Skip, Not now after 5 min wait, and Check for updates when idle. */
internal enum class ComputerChoices { Progress, Recovery, Offer, Check }

// A phone download is a separate choice, never a reason to hide the computer controls.
internal val HostUpdates.computerChoices: ComputerChoices
    get() = when {
        isUnderWay -> ComputerChoices.Progress
        hasFailed -> ComputerChoices.Recovery
        canAccept -> ComputerChoices.Offer
        else -> ComputerChoices.Check
    }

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
    LaunchedEffect(updates.hasFailed, updates.isUnderWay) {
        if (updates.hasFailed) app.store.reportUiFailure("updates", "shown")
        else if (!updates.isUnderWay) app.store.uiFailures.clear("updates")
    }
    if (app.hasNewVersion) Box(Modifier.inset.padding(vertical = 8.dp)) { NewVersion(app.laterVersion.offered, updates.isPhonesTurn) }
    val waitedOverFiveMin = updates.waitingSinceMillis?.let { System.currentTimeMillis() - it >= 300_000L } == true
    when (updates.computerChoices) {
        ComputerChoices.Progress -> {
            if (waitedOverFiveMin && updates.canCancel) {
                choice("Not now", Action.Cancel, isPrimary = false)
            } else if (updates.isSilentTenMinutes) {
                Pill("Check again", primary = false, Modifier.inset.padding(vertical = 4.dp).fillMaxWidth()) {
                    app.viewModelScope.launch { updates.refresh() }
                }
            }
        }
        ComputerChoices.Recovery -> {
            if (status != null && updates.allows(Action.Retry, status)) {
                choice("Try again", Action.Retry, isPrimary = true)
            } else if (!updates.isLooking) {
                Pill("Check for updates", primary = true, Modifier.inset.padding(vertical = 4.dp).fillMaxWidth()) {
                    app.viewModelScope.launch {
                        updates.check()
                        app.laterVersion.read()
                    }
                }
            }
            choice("Skip this version", Action.Skip, isPrimary = false)
        }
        ComputerChoices.Offer -> {
            choice(if (!updates.phoneNeedsUpdate) "Update" else "Update computer", Action.Update, isPrimary = !updates.isPhonesTurn)
            if (!updates.isPhonesTurn && status?.isDeferred == false) choice("Later", Action.Later, isPrimary = false)
        }
        ComputerChoices.Check -> {
            if (!updates.isLooking && !updates.isSettling) {
                Pill("Check for updates", primary = false, Modifier.inset.padding(vertical = 4.dp).fillMaxWidth()) {
                    app.viewModelScope.launch {
                        updates.check()
                        app.laterVersion.read()
                    }
                }
            }
        }
    }
}

@Composable
private fun Notes(status: HostUpdate) {
    val raw = status.notes?.trim().orEmpty()
    val lines = remember(raw) { cleanNoteLines(raw) }
    if (lines.isEmpty()) return
    val context = LocalContext.current
    val brand = Brand.current
    var isWhole by rememberSaveable(status.target) { mutableStateOf(false) }
    val shown = if (isWhole) lines else lines.take(3)
    val extra = (lines.size - 3).coerceAtLeast(0)
    SettingsHeading("What’s new")
    SelectionContainer(Modifier.inset.padding(vertical = 6.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            shown.forEach { line -> BasicText(line, style = body(brand.muted)) }
        }
    }
    Row(
        Modifier.inset.padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (extra > 0) {
            Pill(if (isWhole) "Show less" else "Show $extra more", primary = false) { isWhole = !isWhole }
        }
        BasicText(
            "All changes\u2060\u200A\u2197",
            Modifier.clickable {
                runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, "https://github.com/eric-edouard/life/releases".toUri())) }
            }.padding(vertical = 8.dp),
            style = small(brand.ai),
        )
    }
}

@Composable
private fun Versions(updates: HostUpdates, hostComputer: SettingsView.HostComputer?) {
    val brand = Brand.current
    val context = LocalContext.current
    val installed = remember(context) { installedVersion(context) }
    SettingsHeading("Versions")
    // Pick #5 & #6: faithful computer picture stays visible during updates, matching iPhone.
    Box(Modifier.inset.width(120.dp)) {
        LaptopPicture(
            state = ComputerState(ComputerState.Power.Awake),
            hostComputer = hostComputer,
            showMark = true,
        )
    }
    Column(Modifier.inset.padding(vertical = 8.dp), Arrangement.spacedBy(12.dp)) {
        Line("Computer", brand.muted, if (updates.isUnderWay) "Updating" else updates.version ?: "Unknown")
        Line("This phone", brand.muted, installed ?: "Development build")
        updates.status?.satellite?.let { sat ->
            val satNeedsClick = sat.state == "awake" && sat.updateState == "needsClick"
            val satAsleep = sat.state == "asleep" || sat.state == "offline" || sat.state == "never_seen"
            val satPaused = sat.state == "paused"
            val satComputer = sat.hostComputer?.let { SettingsView.HostComputer(it.shape, it.hasScreen) }
                ?: sat.shape?.let { SettingsView.HostComputer(it, null) }
            val satDetail = when (sat.state) {
                "never_seen" -> "Waiting for helper"
                "offline" -> "Offline"
                "asleep" -> "Asleep"
                "paused" -> "Paused"
                "updating" -> "Updating…"
                else -> when {
                    satNeedsClick -> "Needs a click there"
                    sat.version != null -> "Life ${sat.version}"
                    else -> "Connected"
                }
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(Modifier.width(44.dp)) {
                    LaptopPicture(
                        state = ComputerState(if (satAsleep) ComputerState.Power.Asleep else ComputerState.Power.Awake),
                        hostComputer = satComputer,
                        showMark = false,
                        isPaused = satPaused,
                    )
                }
                Column(Modifier.weight(1f)) {
                    BasicText(sat.name, style = body(brand.ink))
                    BasicText(satDetail, style = small(if (satNeedsClick) brand.flag else brand.muted))
                }
            }
        }
    }
}

/** Variant B in-chat update row bound to live `HostUpdates` state (26 Dec 2026 pick). */
@Composable
internal fun HostUpdateThreadRow(app: App, target: String) {
    val updates = app.hostUpdates
    val brand = Brand.current
    val status = updates.status
    val openUpdates = { app.pages.open(SettingsPathPage(SettingsPath.Updates)) }

    when (val state = updates.threadRowState(target)) {
        HostUpdates.ThreadRowState.Hidden -> return
        HostUpdates.ThreadRowState.Settled -> {
            BasicText("✓ Updated to Life $target", Modifier.padding(vertical = 4.dp), style = small(brand.ok))
        }
        HostUpdates.ThreadRowState.Running -> {
            val line = when {
                updates.isSilentTenMinutes -> "Your computer hasn’t come back"
                updates.isSilentThreeMinutes -> "Still updating…"
                status?.phase == Phase.Downloading -> status.progress?.takeIf { it.unit == HostUpdate.Progress.Measure.Bytes }
                    ?.fraction?.let { "Downloading ${(it * 100).roundToInt()}%" } ?: "Downloading…"
                status?.phase == Phase.Waiting -> when (status.reason) {
                    "nightly" -> "Waiting, updating your memory first…"
                    "import" -> "Waiting, bringing in older messages…"
                    "voice" -> "Waiting, finishing a recording…"
                    "ownerStep", "recoveryKey" -> "Needs you on your computer"
                    else -> if (status.stage == "preparing") "Getting ready…" else "Waiting to restart…"
                }
                status?.phase == Phase.Installing -> "Restarting your computer…"
                status?.phase == Phase.Checking -> "Checking your data…"
                else -> "Updating your computer…"
            }
            Column(
                Modifier.fillMaxWidth().clickable(onClickLabel = "Open Updates", onClick = openUpdates).padding(vertical = 4.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                BasicText("Updating to Life $target", style = heading(brand.ink))
                BasicText(line, style = small(brand.muted))
            }
        }
        is HostUpdates.ThreadRowState.Ready -> {
            Column(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                BasicText("Life $target is ready", style = heading(brand.ink))
                BasicText("Life restarts while your computer updates.", style = small(brand.muted))
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (state.canStart && status != null) {
                        Pill("Update", primary = true) {
                            app.store.scope.launch { updates.choose(Action.Update, status) }
                        }
                    }
                    BasicText(
                        "See what’s new\u2060\u200A\u2197",
                        Modifier.clickable(onClick = openUpdates).padding(vertical = 8.dp),
                        style = small(brand.ai),
                    )
                }
            }
        }
        is HostUpdates.ThreadRowState.Failed -> {
            val copy = updates.activeFailure?.let(::failureWords)
            Column(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                BasicText(copy?.headline ?: "The update stopped", style = heading(brand.flag))
                BasicText(copy?.detail ?: "Open Updates to see what happened.", style = small(brand.muted))
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (state.canRetry && status != null) {
                        Pill("Try again", primary = true) {
                            app.store.reportUiFailure("updates", "retry")
                            app.store.scope.launch { updates.choose(Action.Retry, status) }
                        }
                        BasicText(
                            "See details\u2060\u200A\u2197",
                            Modifier.clickable(onClick = openUpdates).padding(vertical = 8.dp),
                            style = small(brand.ai),
                        )
                    } else {
                        Pill("Open", primary = false) { openUpdates() }
                    }
                }
            }
        }
    }
}
