package com.ericedouard.life.settings.phone

import com.ericedouard.life.settings.ComputerStepSheet
import com.ericedouard.life.settings.NightlyReport

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.onboarding.ComputerMomentWords
import com.ericedouard.life.onboarding.PhoneSignInStep
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.TryAgain
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.text
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/** Where what his computer has to say reaches him: alerts by themselves, and the nightly report by email if he wants (the iPhone's `ComputerAlertsPage`). */
data object ComputerAlertsPage : SettingsPlace {
    @Composable override fun Content(app: App) =
        SettingsFrame(app, "Computer alerts", null, SettingsAsk.of(SettingsArea.Interruptions)) { view ->
            val setting = view.setting(SettingsMap.NIGHTLY_REPORT)
            val report = view.nightlyReport
            if (setting == null || report == null) {
                Said(Setting.CANT_TELL)
                TryAgain(app, "Check again")
            } else {
                ComputerAlerts(app, setting, report)
            }
        }
}

@Composable
private fun ComputerAlerts(app: App, setting: Setting, report: NightlyReport) {
    val model = app.store.settingsModel
    val chosen = model.shown(setting)?.text
    val isBusy = model.isBusy(setting.key)
    val scope = rememberCoroutineScope()
    /** His tap while Google was missing, carried out once that sign-in is done. */
    val waitingTap = remember { NightlyReport.WaitingTap() }
    var isSigningIn by remember { mutableStateOf(false) }
    var isAtComputer by remember { mutableStateOf(false) }

    // The tile names the address it goes to: his tap is his yes.
    fun turnOn(address: String) = model.change(setting, JsonPrimitive(address), isConfirmed = true)

    /** The sign-in closed: done, his tap is carried out for the account it made ready, unless he tapped anything since. */
    fun closeSignIn() {
        isSigningIn = false
        isAtComputer = false
        val tap = waitingTap.held ?: return
        scope.launch {
            val read = model.refresh()?.nightlyReport
            waitingTap.take(tap, read)?.let(::turnOn)
        }
    }

    AlertsPicture(report, isEmailed = chosen != null)
    Column(Modifier.inset.fillMaxWidth().selectableGroup(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        report.choices(chosen).forEach { choice ->
            val standing = if (choice.isChosen) report.standing(choice.id) else null
            ChoiceTile(
                "By email", choice.detail, choice.isChosen, standing,
                // Google unread, and email off: there is no account to turn on.
                isEnabled = !isBusy && (choice.act != NightlyReport.Act.Nothing || choice.isChosen),
            ) {
                waitingTap.drop()
                when (val act = choice.act) {
                    is NightlyReport.Act.TurnOn -> turnOn(act.address)
                    NightlyReport.Act.SignIn -> {
                        if (!choice.isChosen) waitingTap.hold(choice, report)
                        isSigningIn = true
                    }
                    NightlyReport.Act.Nothing -> {}
                }
            }
        }
        ChoiceTile("Off", "It stays on your computer", chosen == null, isEnabled = !isBusy) {
            waitingTap.drop()
            if (chosen != null) model.change(setting, JsonNull, isConfirmed = true)
        }
    }
    model.refusal(setting.key)?.let { Said(it, isProblem = true) }

    if (isSigningIn) {
        PhoneSignInSheet(
            app,
            ComputerMomentWords(
                title = "Sign in with Google", lead = "Life sends the report from your account to you alone.",
                doneTitle = "Google is connected", doneLead = "",
            ),
            atComputer = {
                isSigningIn = false
                isAtComputer = true
            },
        ) { closeSignIn() }
    }
    if (isAtComputer) ComputerStepSheet(app, "google", opensAtOnce = true) { closeSignIn() }
}

/** A sign-in to Google or an AI account (`stepId`) over the page. `address`: the account it is for, empty for one more, null for the one the computer knows. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PhoneSignInSheet(
    app: App, words: ComputerMomentWords, address: String? = null, stepId: String = "google", atComputer: () -> Unit, close: () -> Unit,
) = ModalBottomSheet(
    onDismissRequest = close,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    containerColor = Brand.current.page,
) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 28.dp)) {
        PhoneSignInStep(
            app, words, stepId = stepId, googleAddress = address, doneLabel = "Done", onAtComputer = atComputer, onDone = close,
        )
    }
}

/** His AI account's sign-in over the page, here or at the computer where it can't be done here. */
@Composable
internal fun AiSignInSheet(app: App, close: () -> Unit) {
    var isAtComputer by remember { mutableStateOf(false) }
    val words = remember {
        val view = app.store.settingsModel.view
        val stage = ComputerStepStage.of("agents", view, isOutOfReach = false)
        ComputerMomentWords(title = stage.title, lead = stage.lead, doneTitle = stage.title, doneLead = "")
    }
    if (isAtComputer) ComputerStepSheet(app, "agents", opensAtOnce = true, close = close)
    else PhoneSignInSheet(app, words, stepId = "agents", atComputer = { isAtComputer = true }, close = close)
}

/** His phone with an alert on it and the report as a letter, each over where it reaches him. */
@Composable
private fun AlertsPicture(report: NightlyReport, isEmailed: Boolean) {
    val brand = Brand.current
    Column(
        Modifier.inset.fillMaxWidth().padding(bottom = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Each drawing is centred in its half, over its words.
        Canvas(Modifier.widthIn(max = 280.dp).fillMaxWidth().aspectRatio(200f / 104f)) {
            val unit = size.width / 200f
            fun block(x: Float, y: Float, w: Float, h: Float, r: Float, color: Color) =
                drawRoundRect(color, Offset(x * unit, y * unit), Size(w * unit, h * unit), CornerRadius(r * unit))
            block(27f, 10f, 46f, 88f, 11f, brand.card)
            block(33f, 28f, 34f, 17f, 5f, brand.flag)
            block(37f, 33f, 20f, 2.5f, 1.25f, brand.page)
            block(37f, 38f, 13f, 2.5f, 1.25f, brand.page)
            // The report out of its envelope; faded while no email goes.
            val shown = if (isEmailed) 1f else 0.5f
            block(109f, 24f, 82f, 60f, 9f, brand.card.copy(alpha = shown))
            block(119f, 8f, 62f, 56f, 4f, Color.White.copy(alpha = shown))
            block(126f, 16f, 30f, 4f, 2f, Color(0xFF0D0E11).copy(alpha = shown))
            listOf(48f, 42f, 46f).forEachIndexed { index, width ->
                block(126f, 26f + index * 6f, width, 2.5f, 1.25f, Color(0xFF57544F).copy(alpha = shown))
            }
            val front = Path().apply {
                moveTo(109f * unit, 46f * unit)
                lineTo(150f * unit, 69f * unit)
                lineTo(191f * unit, 46f * unit)
                lineTo(191f * unit, 75f * unit)
                quadraticTo(191f * unit, 84f * unit, 182f * unit, 84f * unit)
                lineTo(118f * unit, 84f * unit)
                quadraticTo(109f * unit, 84f * unit, 109f * unit, 75f * unit)
                close()
            }
            drawPath(front, brand.muted.copy(alpha = shown))
        }
        Row(Modifier.widthIn(max = 280.dp).fillMaxWidth()) {
            Place("Alerts", if (report.alertsOn == "phone") "On your phone" else "On your computer", Modifier.weight(1f))
            Place("Nightly report", if (isEmailed) "By email" else "On your computer", Modifier.weight(1f))
        }
    }
}

@Composable
private fun Place(name: String, words: String, modifier: Modifier) {
    val brand = Brand.current
    Column(modifier.semantics(mergeDescendants = true) {}, horizontalAlignment = Alignment.CenterHorizontally) {
        BasicText(name, style = heading(brand.ink).copy(textAlign = TextAlign.Center))
        BasicText(words, style = small(brand.muted).copy(textAlign = TextAlign.Center))
    }
}

/** One of the page's choices, ticked when it is the one. */
@Composable
private fun ChoiceTile(
    title: String, detail: String, isChosen: Boolean, standing: NightlyReport.Standing? = null, isEnabled: Boolean = true,
    pick: () -> Unit,
) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = 64.dp).clip(RoundedCornerShape(Brand.block)).background(brand.card)
            .selectable(isChosen, isEnabled, role = Role.RadioButton) {
                haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                pick()
            }
            .padding(16.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(title, style = heading(if (isEnabled) brand.ink else brand.muted))
            BasicText(detail, style = small(brand.muted))
            standing?.let { BasicText(it.words, style = small(if (it.isFlagged) brand.flag else brand.muted)) }
        }
        if (isChosen && standing?.isFlagged != true) {
            Icon(painterResource(R.drawable.ic_tick), contentDescription = null, tint = brand.ok, modifier = Modifier.size(20.dp))
        }
    }
}
