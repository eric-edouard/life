package com.ericedouard.life.settings

import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.connector.LifeError

import android.content.Context
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.pendant.SyncService
import com.ericedouard.life.pendant.isPendantFull
import com.ericedouard.life.pendant.moment
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.thread.NotificationsStep
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import java.time.ZoneId
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.ericedouard.life.settings.privacy.BACKUP
import com.ericedouard.life.settings.phone.ComputerStepSheet
import com.ericedouard.life.settings.phone.SettingsReminders
import com.ericedouard.life.settings.phone.isMyConversationsChosen

/** How long a toast with Undo stays. */
private const val UNDO_MILLIS = 8_000L

/** What the phone holds now of what may need him. A reminder put off ends as soon as a read says it is solved. */
@Composable
internal fun settingsFacts(app: App): SettingsFacts {
    val model = app.store.settingsModel
    val thread = app.thread
    val isMyConversations = isMyConversationsChosen(model.view, model::shown)
    LaunchedEffect(isMyConversations) {
        if (isMyConversations) app.newVoices.refresh()
    }
    val facts = SettingsFacts.of(
        model.view, model.failure, model.integrations, model.integrationsFailure,
        isOutOfReach = thread.outOfReachSince != null && !app.hostUpdates.isUpdatingComputer,
        isOffline = thread.outOfReachReason == OutOfReachReason.Offline,
        isPendantFull = isPendantFull(app), phone = mapOf(NotificationsStep.id to NotificationsStep.isDone(app)),
        isUnknownPhone = thread.outOfReachReason == OutOfReachReason.UnknownPhone,
        hasUnheardVoicesForADay = isMyConversations && app.newVoices.hasUnheardForADay(),
    )
    LaunchedEffect(facts) { app.store.settings.changeReminders { it.forgetSolved(facts::isSolved) } }
    return facts
}

@Composable
internal fun needsNow(app: App, facts: SettingsFacts): SettingsNeeds {
    val reminders by app.store.settings.reminders.collectAsStateWithLifecycle()
    // Again each minute: a reminder comes due while the page is open.
    var minute by remember { mutableIntStateOf(0) }
    WhileInFront {
        while (true) {
            minute++
            delay(60_000)
        }
    }
    return remember(facts, reminders, minute) { facts.needs(reminders, System.currentTimeMillis()) }
}

/** What needs him: one card, the most serious first, and what waits behind it on one line. */
@Composable
internal fun NeedsHim(app: App, facts: SettingsFacts, needs: SettingsNeeds) {
    val alert = needs.alerts.firstOrNull()
    if (alert == null) {
        needs.setup?.let { SetupCard(app, it) }
        return
    }
    AlertCard(app, alert, facts.view)
    val names = needs.alerts.drop(1).mapIndexed { index, it -> if (index == 0) it.name else it.nameInside } + listOfNotNull("setup".takeIf { needs.setup != null })
    if (names.size > 1) SettingsRow("${names.size} more waiting", names.joinToString(", ")) { app.pages.open(WaitingPage) }
    else NeedsRows(app, facts, needs.copy(alerts = needs.alerts.drop(1)))
}

/** The one thing that needs him now: what it is, its fix, a way out that changes the setting itself, and ✕ for later. */
@Composable
private fun AlertCard(app: App, alert: SettingsAlert, view: SettingsView?) {
    val brand = Brand.current
    val context = LocalContext.current
    val model = app.store.settingsModel
    val window = alert.windowWaiting(view)
    val fix = rememberFix(app, alert.id, alert.landing)
    Card {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(Modifier.size(28.dp).background(brand.flag, CircleShape).clearAndSetSemantics {}, Alignment.Center) {
                BasicText("!", style = heading(brand.page))
            }
            val backup = view?.setupStep("backup")
            val alertTitle = alert.title(backup)
            CardWords(alertTitle, alert.line(app.thread.outOfReachSince, window, backup) { moment(context, it) }, Modifier.weight(1f))
            PutAway(app, alert.id, alertTitle, alert.home)
        }
        val wayOut = alert.wayOut?.takeIf { view?.setting(it.key)?.isUnavailable == false }
        if (alert.landing.isBuilt || wayOut != null) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                wayOut?.let { out ->
                    Pill(out.button, primary = false) {
                        if (!model.isBusy(out.key)) model.leave(out, view!!, app.toasts) { app.viewModelScope.launch { model.refreshIntegrations() } }
                    }
                }
                if (alert.landing.isBuilt) Pill(if (window == null) alert.button else "Continue", primary = true) { fix.start(context) }
            }
        }
        val said = fix.said ?: wayOut?.let { model.refusal(it.key) }
        said?.let { BasicText(it, style = small(if (fix.isRefused || fix.said == null) brand.flag else brand.muted)) }
    }
}

/** "Finish your setup": how much is left, what the next step gives him, and the way straight to it. Calm: nothing broke. */
@Composable
private fun SetupCard(app: App, setup: SetupProgress) {
    val context = LocalContext.current
    val next = setup.next ?: return
    val fix = rememberFix(app, next.id, next.landing ?: return)
    Card {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            SetupRing(setup)
            CardWords("Finish your setup", listOfNotNull("${setup.checklistWords}.", setup.nextWords).joinToString(" "), Modifier.weight(1f))
            PutAway(app, SettingsReminders.SETUP, "Finish your setup", "Computer setup")
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Pill("All steps", primary = false) { app.openSettings(SettingsOpening(listOf(SettingsPath.ComputerSetup))) }
            Pill(if (setup.done == 0) "Start" else "Continue", primary = true) { fix.start(context) }
        }
        fix.said?.let { BasicText(it, style = small(if (fix.isRefused) Brand.current.flag else Brand.current.muted)) }
    }
}

@Composable
private fun Card(content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.padding(horizontal = 12.dp, vertical = 8.dp).fillMaxWidth().background(Brand.current.card, RoundedCornerShape(Brand.block)).padding(16.dp),
    Arrangement.spacedBy(16.dp), content = content,
)

@Composable
private fun CardWords(title: String, line: String, modifier: Modifier) = Column(modifier, Arrangement.spacedBy(4.dp)) {
    val brand = Brand.current
    BasicText(title, Modifier.semantics { heading() }, style = heading(brand.ink))
    BasicText(line, style = body(brand.muted))
}

/** Setup's steps as ticks: what is done in ink, the rest quiet. The words beside it say the same. */
@Composable
private fun SetupRing(setup: SetupProgress) {
    val brand = Brand.current
    Canvas(Modifier.size(40.dp)) {
        val width = size.width * minOf(0.1f, 1.5f / setup.total)
        repeat(setup.total) {
            rotate(360f * it / setup.total) {
                drawRoundRect(
                    if (it < setup.done) brand.ink else brand.tint, Offset((size.width - width) / 2, 0f), Size(width, size.height * 0.22f), CornerRadius(width / 2),
                )
            }
        }
    }
}

/** ✕ in a card's corner: tomorrow, in a week or never, each with Undo. */
@Composable
private fun PutAway(app: App, id: String, title: String, home: String) {
    var isOpen by remember { mutableStateOf(false) }
    val store = app.store.settings
    Box {
        IconButton({ isOpen = true }, Modifier.size(48.dp)) {
            Icon(painterResource(R.drawable.ic_close), "Remind me later: $title", tint = Brand.current.muted)
        }
        DropdownMenu(isOpen, onDismissRequest = { isOpen = false }) {
            SettingsReminders.Choice.entries.forEach { choice ->
                DropdownMenuItem({ Text(choice.words) }, onClick = {
                    isOpen = false
                    store.changeReminders { it.putAway(id, choice, System.currentTimeMillis(), ZoneId.systemDefault()) }
                    val said = when (choice) {
                        SettingsReminders.Choice.Tomorrow -> "You’ll be reminded tomorrow"
                        SettingsReminders.Choice.InAWeek -> "You’ll be reminded in a week"
                        SettingsReminders.Choice.Never -> "Never again. Find it in $home"
                    }
                    app.toasts.post(
                        Toast(said, action = Toast.Action("Undo") { store.changeReminders { it.remindAgain(id) } }), about = "reminder", millis = UNDO_MILLIS,
                    )
                })
            }
        }
    }
}

/** On an item's own page, while its reminder is off: the way to have it back on the first screen. */
@Composable
internal fun RemindAgain(app: App, about: String, vararg ids: String) {
    val reminders by app.store.settings.reminders.collectAsStateWithLifecycle()
    val now = System.currentTimeMillis()
    // The soonest of them: this row stands for them all.
    val back = ids.mapNotNull { reminders.back(it, now) }.minOrNull() ?: return
    PlainRow(SettingsReminders.words(back, now, ZoneId.systemDefault()), about, trailing = {
        RowButton("Remind me", about) { app.store.settings.changeReminders { ids.fold(it, SettingsReminders::remindAgain) } }
    })
}

/** Asks first, then turns the setting off; its toast's Undo puts it back. `changed` once Life took either. */
internal fun SettingsModel.leave(out: WayOut, view: SettingsView, toasts: Toasts, changed: () -> Unit) {
    val setting = view.setting(out.key) ?: return
    fun put(isOn: Boolean, kept: () -> Unit = {}, lost: (String) -> Unit = {}) = changePart(
        setting, isConfirmed = true, lost = lost,
        kept = {
            kept()
            changed()
        },
    ) { out.put(setting, it, isOn) }
    val undo = Toast.Action("Undo") {
        put(isOn = true, lost = { why -> toasts.post(Toast("Undo didn’t work", detail = why, tone = Toast.Tone.Problem)) })
    }
    ask(view, out.question, out.message, out.action, isDestructive = true) {
        put(isOn = false, kept = { toasts.post(Toast(out.said, action = undo), about = "settings-${out.key}", millis = UNDO_MILLIS) })
    }
}

/** "I don’t need this", where a setup step is solved: stops offering it on every phone, with Undo (the iPhone's `SkipSetupStep`). */
@Composable
internal fun SkipSetupStep(app: App, place: Landing, onSkip: () -> Unit = {}) {
    val model = app.store.settingsModel
    val view = model.view
    val phone = mapOf(NotificationsStep.id to NotificationsStep.isDone(app))
    val steps = ListedSetupStep.skippable(place, view, phone)
    if (steps.isEmpty()) return
    var leaving by remember { mutableStateOf<String?>(null) }
    var failure by remember { mutableStateOf<String?>(null) }

    fun skip(step: ListedSetupStep) {
        val originPairing = view?.readFrom?.takeIf { it.isNotEmpty() } ?: app.store.api()?.pairingId ?: return
        leaving = step.id
        failure = null
        app.viewModelScope.launch {
            val result = model.skipSetupStep(step.id, isSkipped = true, expectedPairingId = originPairing)
            leaving = null
            when (result) {
                SettingsModel.SkipResult.PairingChanged -> return@launch
                is SettingsModel.SkipResult.Failed -> {
                    failure = result.reason
                    return@launch
                }
                SettingsModel.SkipResult.Skipped -> {}
            }
            val undo = Toast.Action("Undo") {
                app.viewModelScope.launch {
                    val undoResult = model.skipSetupStep(step.id, isSkipped = false, expectedPairingId = originPairing)
                    if (undoResult is SettingsModel.SkipResult.Failed) {
                        app.toasts.post(Toast("Undo didn’t work", detail = undoResult.reason, tone = Toast.Tone.Problem))
                    }
                }
            }
            app.toasts.post(Toast("Skipped: ${step.label}", action = undo), about = "setup-${step.id}", millis = UNDO_MILLIS)
            onSkip()
        }
    }

    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (step in steps) {
            if (steps.size > 1 || place == Landing.Page(SettingsPath.ComputerSetup)) {
                PlainRow(step.label, step.gain)
            }
            Pill(if (leaving == step.id) "Skipping…" else "I don’t need this", primary = false, Modifier.inset) {
                if (leaving != null || app.thread.outOfReachSince != null) return@Pill
                if (step.id == BACKUP && view != null) {
                    model.ask(
                        view, "Go without a backup?", "If your computer breaks, everything in Life is lost.",
                        "Go without", isDestructive = true,
                    ) { skip(step) }
                } else skip(step)
            }
        }
        failure?.let { Said(it, isProblem = true) }
    }
}

/** What one fix's button does, and what came of it. */
private class Fix(private val app: App, private val landing: Landing, private val openStep: (String) -> Unit) {
    private var asked by mutableStateOf<String?>(null)
    private var isTrying = false
    val said: String? get() = asked
    val isRefused: Boolean get() = false

    fun start(context: Context) {
        when (landing) {
            is Landing.ComputerStep -> openStep(landing.id)
            is Landing.Page -> app.openSettings(SettingsOpening(listOf(landing.path)))
            Landing.Pendant -> app.pages.open(PendantPage)
            Landing.SyncPendant -> {
                SyncService.syncNow(context)
                app.pages.open(PendantPage)
            }
            Landing.Reach -> reach()
        }
    }

    private fun reach() {
        if (isTrying) return
        isTrying = true
        asked = "Trying your computer…"
        app.viewModelScope.launch {
            try {
                app.readSettings()
            } finally {
                isTrying = false
                // Seen only while it still doesn't answer: the card goes once it does.
                asked = when (app.thread.outOfReachReason) {
                    OutOfReachReason.Offline -> "Still offline. Turn off Airplane mode, or join a Wi-Fi network."
                    OutOfReachReason.UnknownPhone -> LifeError.UnknownPhone.reason
                    else -> "Still no answer. At your computer: is it awake, is it online, and is Life open there?"
                }
            }
        }
    }
}

@Composable
private fun rememberFix(app: App, id: String, landing: Landing): Fix {
    var openStepId by remember(id) { mutableStateOf<String?>(null) }
    openStepId?.let { stepId ->
        ComputerStepSheet(app, stepId, opensAtOnce = true, isRepair = id.startsWith("step:") || id == SettingsAlert.BackupStopped.id || id == SettingsAlert.AccessGone.id || id == SettingsAlert.MEMORY_AI) {
            openStepId = null
        }
    }
    return remember(app, id, landing) { Fix(app, landing) { openStepId = it } }
}

/** Each thing on its row with its own button. */
@Composable
private fun NeedsRows(app: App, facts: SettingsFacts, needs: SettingsNeeds) {
    val context = LocalContext.current
    for (alert in needs.alerts) {
        val backup = facts.view?.setupStep("backup")
        val line = alert.line(app.thread.outOfReachSince, alert.windowWaiting(facts.view), backup) { moment(context, it) }
        NeedsRow(app, alert.id, alert.title(backup), line, alert.button, alert.landing)
    }
    needs.setup?.let { setup ->
        val next = setup.next ?: return@let
        NeedsRow(app, next.id, "Finish your setup", listOfNotNull("${setup.checklistWords}.", setup.nextWords).joinToString(" "), if (setup.done == 0) "Start" else "Continue", next.landing ?: return@let)
    }
}

@Composable
private fun NeedsRow(app: App, id: String, title: String, line: String, button: String, landing: Landing) {
    val context = LocalContext.current
    val fix = rememberFix(app, id, landing)
    PlainRow(title, line, trailing = if (landing.isBuilt) { { RowButton(button, title) { fix.start(context) } } } else null)
    fix.said?.let { Said(it, isProblem = fix.isRefused) }
}

/** "Waiting for you": everything at once, each with its fix. */
data object WaitingPage : SettingsPlace {
    @Composable override fun Content(app: App) {
        val model = app.store.settingsModel
        WhileInFront {
            model.refresh()
            model.refreshIntegrations()
        }
        val facts = settingsFacts(app)
        val needs = needsNow(app, facts)
        PageFrame(app, "Waiting for you", field = { AskForChange(app, SettingsAsk.home) }) { padding ->
            SettingsColumn(padding) {
                if (needs.alerts.isEmpty() && needs.setup == null) Said("Nothing is waiting", isLarge = true)
                NeedsRows(app, facts, needs)
            }
        }
    }
}
