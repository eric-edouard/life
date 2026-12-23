package com.ericedouard.life.onboarding

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.rememberDecoratedNavEntries
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.readReporting
import com.ericedouard.life.connector.setReporting
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsPathPage
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.toasts.ToastRoom
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Setup, over the whole screen in place of the tabs: one step at a time, then "You’re all set". */
@Composable
fun SetupScreen(app: App) {
    val setup = app.setup
    val brand = Brand.current
    val step = (setup.stages.lastOrNull() as? SetupStage.Asking)?.step
    // Opened from Inbox, it can be put away; the first time, back leaves the app and setup waits.
    val canClose = setup.record.isAgain && setup.stages.size == 1 && step != null
    val undo: () -> Unit by rememberUpdatedState(step?.onLeave(app) ?: {})
    val back = {
        undo()
        if (canClose) setup.close() else setup.back()
    }
    BackHandler(canClose, back)
    // Put away by a link he followed, too. Turned, or behind a pairing link, it is still open.
    DisposableEffect(setup) {
        onDispose { if (!setup.record.isOpen) undo() }
    }
    Scaffold(
        topBar = {
            Column {
                CenterAlignedTopAppBar(
                    title = { if (step != null) Progress(setup.asked.indexOf(step), setup.asked.size) },
                    navigationIcon = {
                        if (setup.stages.size > 1 || canClose) {
                            IconButton(back) {
                                Icon(painterResource(R.drawable.ic_back), contentDescription = "Back")
                            }
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = brand.page, scrolledContainerColor = brand.page),
                )
                ToastRoom(app.toasts)
            }
        },
        containerColor = brand.page,
        contentWindowInsets = WindowInsets.safeDrawing,
    ) { padding ->
        NavDisplay(
            entries = rememberDecoratedNavEntries(
                setup.stages.map { stage ->
                    NavEntry(stage, contentKey = (stage as? SetupStage.Asking)?.step?.id ?: "all set") {
                        ScrollingColumn(padding) {
                            when (stage) {
                                is SetupStage.Asking -> Asking(app, stage.step)
                                SetupStage.AllSet -> AllSet(app)
                            }
                        }
                    }
                },
                listOf(rememberSaveableStateHolderNavEntryDecorator()),
            ),
            modifier = Modifier.fillMaxSize(),
            onBack = back,
        )
    }
}

/** Where he is: a mark per step, the current one longer. */
@Composable
private fun Progress(index: Int, count: Int) {
    val brand = Brand.current
    Row(
        Modifier.clearAndSetSemantics { contentDescription = "Step ${index + 1} of $count" },
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        repeat(count) {
            Spacer(Modifier.width(if (it == index) 24.dp else 8.dp).height(4.dp).background(if (it <= index) brand.ink else brand.tint, CircleShape))
        }
    }
}

@Composable
private fun Asking(app: App, step: SetupStep) {
    val setup = app.setup
    val haptics = LocalHapticFeedback.current
    val isDone = setup.has(step)
    // Come back to, it waits for his tap.
    val wasDone = remember { isDone }
    Titled(step.title, step.lead)
    when {
        !isDone -> {
            val undo = step.onLeave(app)
            val leave = {
                undo()
                setup.leave(step)
            }
            step.Content(app, leave)
            Pill(step.notNow, primary = false, Modifier.fillMaxWidth(), onClick = leave)
        }
        wasDone -> Pill("Continue", primary = true, Modifier.fillMaxWidth()) { setup.goOn(step) }
        else -> {
            BasicText("✓ Done", Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = body(Brand.current.ok))
            LaunchedEffect(Unit) {
                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                delay(DONE_MILLIS)
                setup.goOn(step)
            }
        }
    }
}

@Composable
private fun Titled(heading: String, lead: String) {
    val brand = Brand.current
    BasicText(heading, Modifier.semantics { heading() }, style = title(brand.ink))
    QuietNote(lead)
}

@Composable
private fun AllSet(app: App) {
    val left = app.setup.left.joinToString { it.title }
    Titled(
        "You’re all set",
        "Life is ready on this phone." + if (left.isEmpty()) "" else " Inbox keeps what you left for later: $left.",
    )
    if (app.store.pendant.recorder != null) QuietNote("Your Omi is paired. The Pendant page shows its last sync.")
    LaunchedEffect(Unit) { app.voice.readStatus() }
    if (app.voice.status?.run { isConfirmed == false && canRecord } == true) {
        QuietNote("Life doesn’t know your voice yet. Read it a short phrase now, or later in Settings.")
        Pill("Teach Life your voice", primary = false, Modifier.fillMaxWidth()) {
            app.finishSetup()
            app.pages.open(SettingsPathPage(SettingsPath.VoiceRecognition))
        }
    }
    Reporting(app)
    Pill("Open Life", primary = true, Modifier.fillMaxWidth(), onClick = app::finishSetup)
}

/** Life's two developer reports as one switch, on until he turns it off: shown as Life has it, never guessed. */
@Composable
private fun Reporting(app: App) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    var isOn by remember { mutableStateOf<Boolean?>(null) }
    var isSaving by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableStateOf(0) }
    LaunchedEffect(attempt) {
        problem = null
        try {
            isOn = app.store.api()?.readReporting()
        } catch (e: LifeError) {
            problem = e.reason
        }
    }
    val on = isOn
    val words = "Share usage and error reports with Life’s developer. Never your words or recordings."
    Row(
        Modifier.fillMaxWidth().then(
            if (on == null) Modifier else Modifier.toggleable(on, enabled = !isSaving, role = Role.Switch) { wanted ->
                isSaving = true
                problem = null
                scope.launch {
                    app.store.api()?.setReporting(wanted)?.let {
                        isOn = it.isOn
                        problem = it.problem
                    }
                    isSaving = false
                }
            },
        ),
        horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.weight(1f).padding(vertical = 12.dp)) { BasicText(words, style = small(brand.muted)) }
        if (on != null) Switch(on, onCheckedChange = null, enabled = !isSaving)
    }
    problem?.let {
        BasicText(it, style = small(brand.flag))
        if (on == null) Pill("Try again", primary = false) { attempt++ }
    }
}

/** How long a step's tick stays before the next one. */
private const val DONE_MILLIS = 900L
