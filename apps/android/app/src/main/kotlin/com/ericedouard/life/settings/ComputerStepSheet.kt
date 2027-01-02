package com.ericedouard.life.settings

import com.ericedouard.life.connector.OutOfReachReason

/** The computer's step that opens macOS's Automation settings. No setup read lists it, so nothing here ever says done. */
internal const val AUTOMATION_STEP = "permission:automation"

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.phone.ComputerStepStage
import com.ericedouard.life.settings.phone.ComputerSystem
import com.ericedouard.life.settings.phone.DraftSignIn
import com.ericedouard.life.settings.phone.FinishLine
import com.ericedouard.life.settings.phone.FinishStage
import com.ericedouard.life.settings.phone.FinishStep
import com.ericedouard.life.settings.phone.FinishWindow
import com.ericedouard.life.settings.phone.stage
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Close together while he is likely at the computer, then slower: an hour in all, as long as Life waits there. */
private const val POLL_SOON_COUNT = 120
private const val POLL_LATER_COUNT = 216
private const val POLL_SOON_MS = 3_000L
private const val POLL_LATER_MS = 15_000L

/**
 * One computer step as a bottom sheet that opens it on the computer, follows it until it is done, and says when a window
 * was left open or locked there (the iPhone's `FinishAtComputer` and `ComputerStepView`).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ComputerStepSheet(
    app: App,
    stepId: String,
    opensAtOnce: Boolean = false,
    isRepair: Boolean = false,
    didNotHold: Boolean = false,
    /** It may read done, and he asks to do it again (Google, for one account). */
    asksAgain: Boolean = false,
    /** From a refused mail's draft: the account it goes from (`DraftSignIn`). */
    draftAddress: String? = null,
    /** From a draft macOS refused to send: the app Life must be allowed to use (`DraftAutomation.kt`). */
    automationTarget: AnswerResult.AutomationTarget? = null,
    close: () -> Unit,
) {
    val model = app.store.settingsModel
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val brand = Brand.current
    val system = ComputerSystem.of(app.hostUpdates.status?.platform)
    var isOpening by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    var hasOpened by remember { mutableStateOf(false) }
    var wasThere by remember { mutableStateOf(false) }
    var opened by remember { mutableIntStateOf(0) }
    var draftSignIn by remember { mutableStateOf(draftAddress?.let { DraftSignIn(it) }) }

    val view = model.view
    val isOutOfReach = app.thread.outOfReachSince != null
    val resolved = resolveStepSheetStage(
        stepId = stepId,
        view = view,
        isOutOfReach = isOutOfReach,
        hasOpened = hasOpened,
        isRepair = isRepair,
        didNotHold = didNotHold,
        draftSignIn = draftSignIn,
        automationTarget = automationTarget,
        system = system,
        isOpening = isOpening,
        outOfReachReason = app.thread.outOfReachReason,
        asksAgain = asksAgain,
    )
    val state = resolved.state
    val stageTitle = resolved.title
    val stageLead = resolved.lead
    val stageLines = resolved.lines
    val finishStage = resolved.finishStage
    // An open Automation page says nothing more to any read: only its lock, or a computer out of reach, can change.
    val isWatching = (state.isWaiting && (automationTarget == null || state != FinishStage.State.Open)) ||
        (hasOpened && state == FinishStage.State.Ask)

    fun openOnComputer() {
        val api = app.store.api() ?: return
        if (isOpening) return
        isOpening = true
        failure = null
        scope.launch {
            val before = if (isOutOfReach || draftSignIn != null) model.refresh() else null
            try {
                api.openComputerSetup(stepId)
                draftSignIn?.let {
                    model.refresh()
                    draftSignIn = it.opened(before)
                }
                // Whether the computer is locked, as the page that opened there says it.
                if (automationTarget != null) model.refresh()
                hasOpened = true
                wasThere = false
                opened++
            } catch (e: LifeError) {
                failure = e.reason
            } finally {
                isOpening = false
            }
        }
    }

    LaunchedEffect(state) {
        failure = null
        if (state == FinishStage.State.Open || state == FinishStage.State.Locked) wasThere = true
        if (state == FinishStage.State.Ask && wasThere) {
            hasOpened = false
            wasThere = false
        }
        if (state == FinishStage.State.Done) haptics.performHapticFeedback(HapticFeedbackType.Confirm)
    }

    LaunchedEffect(opensAtOnce) {
        // For a draft, a window an earlier tap left open there is asked for again: this tap is for this account.
        if (opensAtOnce && (state == FinishStage.State.Ask || (draftSignIn != null && state != FinishStage.State.NoAnswer))) openOnComputer()
    }

    LaunchedEffect(isWatching, opened) {
        if (!isWatching) return@LaunchedEffect
        for (look in 0 until (POLL_SOON_COUNT + POLL_LATER_COUNT)) {
            delay(if (look < POLL_SOON_COUNT) POLL_SOON_MS else POLL_LATER_MS)
            model.refresh()
        }
    }

    ModalBottomSheet(
        onDismissRequest = close,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = brand.page,
    ) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            val pictureState = if (finishStage != null && state == FinishStage.State.Ask && finishStage.isTheirs) {
                FinishStage.State.Open
            } else state
            FinishPicture(pictureState, finishStage?.window, system)
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                BasicText(stageTitle, Modifier.semantics { heading() }, style = title(brand.ink))
                BasicText(stageLead, style = body(brand.muted).copy(textAlign = TextAlign.Center))
            }
            if (stageLines.isNotEmpty()) {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    stageLines.forEach { FinishLineRow(it) }
                }
            }
            if (state != FinishStage.State.NoAnswer) failure?.let {
                BasicText(it, Modifier.fillMaxWidth(), style = small(brand.flag))
            }
            StepSheetPills(resolved, onBack = close) {
                if (isOpening) return@StepSheetPills
                if (resolved.back == null && (state == FinishStage.State.Done || state == FinishStage.State.LeftOff)) close()
                else openOnComputer()
            }
            if (!isRepair && !asksAgain && draftAddress == null && automationTarget == null) {
                SkipSetupStep(app, Landing.ComputerStep(stepId), onSkip = close)
            }
        }
    }
}

/** With a way back, both buttons keep their places in every state; only which one leads changes. */
@Composable
internal fun StepSheetPills(stage: StepSheetStage, onBack: () -> Unit, onAct: () -> Unit) {
    val isActNext = stage.isMain && (stage.back == null || stage.state != FinishStage.State.Done)
    stage.back?.let { Pill(it, primary = !isActNext, Modifier.fillMaxWidth(), onClick = onBack) }
    stage.buttonLabel?.let { Pill(it, primary = isActNext, Modifier.fillMaxWidth(), onClick = onAct) }
}

/** Resolved stage model for `ComputerStepSheet`, avoiding any cross-branch null fallback. */
internal data class StepSheetStage(
    val state: FinishStage.State,
    val title: String,
    val lead: String,
    val lines: List<FinishLine>,
    val buttonLabel: String?,
    val isMain: Boolean,
    val finishStage: FinishStage? = null,
    val back: String? = null,
)

internal fun resolveStepSheetStage(
    stepId: String,
    view: SettingsView?,
    isOutOfReach: Boolean,
    hasOpened: Boolean,
    isRepair: Boolean,
    didNotHold: Boolean,
    system: ComputerSystem,
    isOpening: Boolean,
    outOfReachReason: OutOfReachReason? = null,
    asksAgain: Boolean = false,
    draftSignIn: DraftSignIn? = null,
    automationTarget: AnswerResult.AutomationTarget? = null,
): StepSheetStage {
    val finishStep = FinishStep.of(stepId)
    return if (finishStep != null) {
        val stage = FinishStage.of(finishStep, view, isOutOfReach, hasOpened, didNotHold, system, outOfReachReason)
        StepSheetStage(
            state = stage.state,
            title = stage.title,
            lead = stage.lead,
            lines = stage.lines,
            buttonLabel = stage.button(isOpening),
            isMain = !stage.isTheirs,
            finishStage = stage,
        )
    } else {
        val stage = automationTarget?.stage(view, hasOpened, isOutOfReach, outOfReachReason)
            ?: draftSignIn?.stage(view, isOutOfReach, outOfReachReason)
            ?: ComputerStepStage.of(stepId, view, isRepair, didNotHold, isOutOfReach, outOfReachReason, asksAgain)
        StepSheetStage(
            state = stage.state,
            title = stage.title,
            lead = stage.lead,
            lines = stage.lines,
            buttonLabel = stage.button(isOpening),
            isMain = stage.state != FinishStage.State.Open && stage.state != FinishStage.State.Locked,
            back = stage.back,
        )
    }
}

@Composable
private fun FinishLineRow(line: FinishLine) {
    val brand = Brand.current
    val spoken = when (line.mark) {
        FinishLine.Mark.Done -> "Done"
        FinishLine.Mark.Now -> "Now"
        FinishLine.Mark.Next -> "Next"
        FinishLine.Mark.Stopped -> "Stopped here"
    }
    Row(
        Modifier.fillMaxWidth().clearAndSetSemantics {
            contentDescription = listOfNotNull(line.words, spoken, line.note).joinToString(". ")
        },
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(Modifier.padding(top = 2.dp).size(18.dp), contentAlignment = Alignment.Center) {
            when (line.mark) {
                FinishLine.Mark.Done -> Icon(painterResource(R.drawable.ic_tick), contentDescription = null, tint = brand.ok, modifier = Modifier.size(16.dp))
                FinishLine.Mark.Now -> Box(Modifier.size(10.dp).background(brand.ink, CircleShape))
                FinishLine.Mark.Next -> Box(Modifier.size(10.dp).background(brand.tint, CircleShape))
                FinishLine.Mark.Stopped -> Box(Modifier.size(14.dp).background(brand.flag, CircleShape), contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.ic_close), contentDescription = null, tint = brand.page, modifier = Modifier.size(10.dp))
                }
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(line.words, style = if (line.mark == FinishLine.Mark.Now) heading(brand.ink) else body(brand.muted))
            line.note?.let { BasicText(it, style = small(brand.muted)) }
        }
    }
}

/** The computer with the Life window on it, or why it can't be seen. Unknown platform gets neither OS's chrome. */
@Composable
private fun FinishPicture(state: FinishStage.State, window: FinishWindow?, system: ComputerSystem) {
    val brand = Brand.current
    val mark = painterResource(R.drawable.ic_mark)
    val spoken = when (state) {
        FinishStage.State.Open -> window?.let { "Life’s window on your computer: ${it.title}. Its button: ${it.button}." } ?: "Your computer"
        FinishStage.State.Locked -> "Your computer, locked"
        FinishStage.State.NoAnswer -> "Your computer, not answering"
        FinishStage.State.Done -> "Your computer, done"
        FinishStage.State.Unknown, FinishStage.State.Ask, FinishStage.State.LeftOff -> "Your computer"
    }
    Box(
        Modifier.widthIn(max = 260.dp).fillMaxWidth().aspectRatio(200f / 132f).clearAndSetSemantics { contentDescription = spoken },
        contentAlignment = Alignment.Center,
    ) {
        Canvas(Modifier.matchParentSize()) {
            val unit = size.width / 200f
            fun bar(x: Float, y: Float, w: Float, h: Float, r: Float, color: Color) =
                drawRoundRect(color, Offset(x * unit, y * unit), Size(w * unit, h * unit), CornerRadius(r * unit))
            bar(18f, 0f, 164f, 112f, 11f, brand.ink.copy(alpha = 0.22f).compositeOver(brand.page))
            val screenColor = when (state) {
                FinishStage.State.NoAnswer -> Color.Black
                FinishStage.State.Done, FinishStage.State.Locked -> brand.page
                else -> brand.card
            }
            bar(25f, 7f, 150f, 98f, 5f, screenColor)
            bar(0f, 114f, 200f, 16f, 8f, brand.tint)
            when (state) {
                FinishStage.State.Locked -> {
                    bar(84f, 53f, 32f, 26f, 6f, brand.ink)
                    drawArc(
                        brand.ink, startAngle = 180f, sweepAngle = 180f, useCenter = false,
                        topLeft = Offset(90f * unit, 38f * unit), size = Size(20f * unit, 30f * unit),
                        style = Stroke(width = 5f * unit),
                    )
                }
                FinishStage.State.Open -> {
                    bar(42f, 20f, 116f, 72f, if (system == ComputerSystem.Windows) 3f else 7f, brand.page)
                    when (system) {
                        ComputerSystem.Mac -> {
                            repeat(3) { i ->
                                drawCircle(brand.tint, 2.5f * unit, Offset((50f + i * 7f) * unit, 28f * unit))
                            }
                        }
                        ComputerSystem.Windows -> {
                            bar(47f, 24f, 44f, 7f, 2f, brand.tint)
                            bar(134f, 26f, 18f, 3f, 1f, brand.muted)
                        }
                        ComputerSystem.Unknown -> {}
                    }
                    translate(left = 49f * unit, top = 36f * unit) {
                        with(mark) { draw(Size(12f * unit, 12f * unit), colorFilter = ColorFilter.tint(brand.ink)) }
                    }
                    // Window title bar & right-aligned action pill.
                    bar(49f, 53f, 72f, 6f, 3f, brand.ink.copy(alpha = 0.7f))
                    bar(106f, 74f, 44f, 11f, 5.5f, brand.ink)
                }
                FinishStage.State.Done, FinishStage.State.NoAnswer -> {}
                FinishStage.State.Unknown, FinishStage.State.Ask, FinishStage.State.LeftOff -> {
                    translate(left = 82f * unit, top = 38f * unit) {
                        with(mark) { draw(Size(36f * unit, 36f * unit), colorFilter = ColorFilter.tint(brand.muted)) }
                    }
                }
            }
        }
        if (state == FinishStage.State.Done) {
            Icon(painterResource(R.drawable.ic_tick), contentDescription = null, tint = brand.ok, modifier = Modifier.padding(bottom = 14.dp).size(40.dp))
        }
    }
}
