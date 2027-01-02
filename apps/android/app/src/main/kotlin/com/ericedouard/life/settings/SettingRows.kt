package com.ericedouard.life.settings

import android.app.Application
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import com.ericedouard.life.App
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts
import com.ericedouard.life.ui.Brand
import java.time.ZoneId
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.shouldStackRow
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/** A row that opens something: its name, and what it is now. */
@Composable
fun SettingsRow(title: String, detail: String? = null, isFlagged: Boolean = false, isEnabled: Boolean = true, detailColor: Color? = null, open: () -> Unit) =
    PlainRow(
        title,
        detail,
        Modifier.alpha(if (isEnabled) 1f else 0.45f).clickable(enabled = isEnabled, role = Role.Button, onClick = open),
        isFlagged, detailColor = detailColor,
    )

/** A row that opens a page of Settings. */
@Composable
fun SettingsRow(app: App, path: SettingsPath, title: String, detail: String? = null, isFlagged: Boolean = false) =
    SettingsRow(title, detail, isFlagged) { app.openSettings(SettingsOpening(listOf(path))) }

@Composable
fun PlainRow(
    title: String, detail: String? = null, modifier: Modifier = Modifier, isFlagged: Boolean = false,
    leading: (@Composable () -> Unit)? = null, isInset: Boolean = true, detailColor: Color? = null, trailing: (@Composable () -> Unit)? = null,
) {
    val brand = Brand.current
    val stackTrailing = shouldStackRow(LocalDensity.current.fontScale, hasTrailing = trailing != null)
    val base = modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.heightIn(min = MIN_TOUCH_TARGET_DP.dp)
        .then(if (isInset) Modifier.inset else Modifier)
    if (stackTrailing && trailing != null) {
        Column(base.padding(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                leading?.invoke()
                Column(Modifier.weight(1f)) {
                    BasicText(title, style = body(brand.ink))
                    detail?.let { BasicText(it, style = small(detailColor ?: if (isFlagged) brand.flag else brand.muted)) }
                }
            }
            Box(Modifier.align(Alignment.End)) { trailing() }
        }
    } else {
        // Its words keep the same room above and below, with one line or three, a switch or a button.
        Row(base, Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
            leading?.invoke()
            Column(Modifier.weight(1f).padding(vertical = 12.dp)) {
                BasicText(title, style = body(brand.ink))
                detail?.let { BasicText(it, style = small(detailColor ?: if (isFlagged) brand.flag else brand.muted)) }
            }
            trailing?.invoke()
        }
    }
}

/** What a row's button does, said with the row's name (`of`) when spoken. */
@Composable
fun RowButton(words: String, of: String, act: () -> Unit) =
    FilledTonalButton(act, Modifier.heightIn(min = MIN_TOUCH_TARGET_DP.dp), contentPadding = PaddingValues(horizontal = 16.dp)) {
        Text(words, Modifier.semantics { contentDescription = "$words, $of" }, style = small(Color.Unspecified))
    }

/** A group's name over its rows. */
@Composable
fun SettingsHeading(words: String) =
    BasicText(words, Modifier.inset.padding(top = 16.dp, bottom = 4.dp).semantics { heading() }, style = heading(Brand.current.ink))

/** The whole row turns its switch. */
@Composable
fun SwitchRow(title: String, detail: String? = null, isOn: Boolean, isEnabled: Boolean = true, isInset: Boolean = true, set: (Boolean) -> Unit) {
    val haptics = LocalHapticFeedback.current
    val toggle = Modifier.toggleable(isOn, isEnabled, role = Role.Switch) {
        haptics.performHapticFeedback(if (it) HapticFeedbackType.ToggleOn else HapticFeedbackType.ToggleOff)
        set(it)
    }
    PlainRow(title, detail, toggle, isInset = isInset, trailing = {
        Switch(isOn, onCheckedChange = null, enabled = isEnabled, colors = SwitchDefaults.colors(uncheckedTrackColor = Brand.current.tint, uncheckedBorderColor = Color.Transparent))
    })
}

/** One of a few, in a column marked `selectableGroup`. */
@Composable
fun ChoiceRow(title: String, isPicked: Boolean, detail: String? = null, isEnabled: Boolean = true, pick: () -> Unit) {
    val haptics = LocalHapticFeedback.current
    val select = Modifier.selectable(isPicked, isEnabled, role = Role.RadioButton) {
        haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
        pick()
    }
    PlainRow(title, detail, select, leading = { RadioButton(isPicked, onClick = null, enabled = isEnabled) })
}

/**
 * Top segmented selector matching iOS `ChoiceSelector`: a quiet capsule track with the active choice in full ink.
 * Adapts to a 2-column grid for 4 long choices and stacks cleanly in large text.
 */
@Composable
fun <T> ChoiceSelector(
    label: String?,
    choices: List<Pair<T, String>>,
    selection: T?,
    modifier: Modifier = Modifier,
    isEnabled: Boolean = true,
    disabled: Set<T> = emptySet(),
    choose: (T) -> Unit,
) {
    if (choices.isEmpty()) return
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val columns = choiceSelectorColumns(choices.map { it.second }, isLargeText)
    val trackShape = RoundedCornerShape(26.dp)
    val segmentShape = RoundedCornerShape(22.dp)

    val containerModifier = modifier
        .inset
        .padding(vertical = 8.dp)
        .fillMaxWidth()
        .clip(trackShape)
        .background(brand.tint, trackShape)
        .padding(4.dp)
        .selectableGroup()
        .semantics { if (!label.isNullOrBlank()) contentDescription = label }

    @Composable
    fun Segment(value: T, title: String, segmentModifier: Modifier) {
        val isPicked = value == selection
        val segmentEnabled = isEnabled && value !in disabled
        val fill by animateColorAsState(if (isPicked) brand.ink else Color.Transparent, label = "choiceFill")
        val textColor by animateColorAsState(if (isPicked) brand.page else brand.ink, label = "choiceText")
        Box(
            segmentModifier
                .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                .clip(segmentShape)
                .background(fill, segmentShape)
                .selectable(
                    selected = isPicked,
                    enabled = segmentEnabled,
                    role = Role.RadioButton,
                ) {
                    if (!isPicked) {
                        haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                        choose(value)
                    }
                }
                .alpha(if (segmentEnabled) 1f else 0.45f)
                .padding(horizontal = 10.dp, vertical = 10.dp),
            contentAlignment = Alignment.Center,
        ) {
            BasicText(
                text = title,
                style = small(textColor).copy(
                    fontWeight = if (isPicked) FontWeight.SemiBold else FontWeight.Medium,
                    textAlign = TextAlign.Center,
                ),
            )
        }
    }

    if (columns == choices.size) {
        Row(containerModifier, horizontalArrangement = Arrangement.spacedBy(2.dp), verticalAlignment = Alignment.CenterVertically) {
            choices.forEach { (value, title) -> Segment(value, title, Modifier.weight(1f)) }
        }
    } else if (columns == 1) {
        Column(containerModifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            choices.forEach { (value, title) -> Segment(value, title, Modifier.fillMaxWidth()) }
        }
    } else {
        Column(containerModifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            choices.chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(2.dp), verticalAlignment = Alignment.CenterVertically) {
                    row.forEach { (value, title) -> Segment(value, title, Modifier.weight(1f)) }
                }
            }
        }
    }
}

/** How many segments sit side by side before wrapping to a 2-column grid or stacking (mirrors iOS `ChoiceSelector.columns`). */
internal fun choiceSelectorColumns(titles: List<String>, isLargeText: Boolean): Int {
    if (isLargeText || titles.isEmpty()) return 1
    val maxWord = titles.flatMap { it.split(' ') }.maxOfOrNull { it.length } ?: 0
    val maxHalf = (titles.maxOfOrNull { it.length } ?: 0) / 2
    val widest = maxOf(maxWord, maxHalf)
    fun fits(cols: Int): Boolean = widest * cols <= 36
    if (titles.size <= 4 && fits(titles.size)) return titles.size
    return if (titles.size == 4 && fits(2)) 2 else 1
}

@Composable
fun CheckRow(title: String, isOn: Boolean, set: (Boolean) -> Unit) =
    PlainRow(title, modifier = Modifier.toggleable(isOn, role = Role.Checkbox, onValueChange = set), leading = { Checkbox(isOn, onCheckedChange = null) })

/** Whether `setting` may render an interactive switch right inside a list row. */
internal fun isEditableInRow(setting: Setting, shown: JsonElement?): Boolean =
    setting.notYet == null &&
        setting.control.kind == SettingControl.Kind.Switch &&
        setting.key != SettingsMap.UNLOCK_FROM_PHONE &&
        shown != null &&
        setting.isKnown(shown)

/** One setting among others: a switch in place, with `detail` under its name; anything else says what it is now and opens. */
@Composable
fun SettingLine(app: App, view: SettingsView, setting: Setting, detail: String? = null, title: String = setting.label) {
    val model = app.store.settingsModel
    val shown = model.shown(setting)
    Column {
        if (isEditableInRow(setting, shown)) {
            SwitchRow(title, detail, isOn = shown!!.isOn) { model.change(setting, JsonPrimitive(it)) }
        } else {
            SettingsRow(title, listOfNotNull(setting.now(shown), setting.notYet).joinToString("\n").ifEmpty { null }) { app.openSettings(SettingsMap.openingOf(setting)) }
        }
        Standing(app, view, setting)
    }
}

/** Under a setting: why his last change was not kept, and the step at the computer it still waits for, if this app does
 * anything with it. */
@Composable
fun Standing(app: App, view: SettingsView, setting: Setting) {
    val model = app.store.settingsModel
    model.refusal(setting.key)?.let { Said(it, isProblem = true) }
    if (setting.notYet != null) return
    view.missingStep(setting, model.shown(setting))?.let { step ->
        Said("Setup not finished. Until then it does nothing.", isProblem = true)
        OnComputer(app, step.id, "Set up on your computer", isPrimary = false)
    }
}

/** The settings `groups` holds, each on its row; several read as one open together. */
@Composable
fun SettingGroups(app: App, view: SettingsView, groups: List<SettingsMap.Group>) {
    val model = app.store.settingsModel
    for (group in groups) {
        if (group.title.isNotEmpty()) SettingsHeading(group.title)
        for (entry in group.entries) {
            val settings = entry.keys.mapNotNull(view::setting)
            if (entry.title == null) settings.forEach { SettingLine(app, view, it) }
            else SettingsRow(entry.title, lineOf(settings.associateWith(model::shown))) {
                app.openSettings(SettingsOpening(sheet = SettingsSheet.Detail(entry.title, entry.keys)))
            }
        }
    }
}

/** A step's one button: opens its stage sheet that follows the step until done. */
@Composable
fun OnComputer(app: App, step: String, button: String, isPrimary: Boolean) {
    var isOpen by remember(step) { mutableStateOf(false) }
    Pill(button, primary = isPrimary, Modifier.inset.padding(vertical = 4.dp)) { isOpen = true }
    if (isOpen) ComputerStepSheet(app, step, opensAtOnce = true) { isOpen = false }
}

/** Whether tapping a step row opens the polling setup sheet or invokes `open_mac_setup_step` directly. */
internal enum class StepRowAction { OpenSheet, OpenDirectly }

internal fun stepRowAction(step: MacStep): StepRowAction =
    if (step.needsHim || step.status == MacStep.Status.Waiting) StepRowAction.OpenSheet else StepRowAction.OpenDirectly

/** A step among others: unfinished/waiting steps open the stage sheet; completed steps with `canOpen` open directly. */
@Composable
fun StepRow(app: App, view: SettingsView, step: MacStep) {
    val scope = rememberCoroutineScope()
    var isOpen by remember(step.id) { mutableStateOf(false) }
    var failure by remember(step.id) { mutableStateOf<String?>(null) }
    var isOpening by remember(step.id) { mutableStateOf(false) }
    val detail = listOfNotNull(view.word(step), step.caption.takeIf { step.needsHim }).joinToString("\n")
    val canOpen = step.needsHim || step.canOpen
    val action = stepRowAction(step)
    Column {
        PlainRow(
            step.label, detail.ifEmpty { null }, isFlagged = step.status == MacStep.Status.Broken,
            trailing = if (canOpen) {
                {
                    RowButton(if (step.needsHim) "Set up" else "Open", step.label) {
                        if (action == StepRowAction.OpenSheet) {
                            isOpen = true
                        } else if (!isOpening) {
                            val api = app.store.api() ?: return@RowButton
                            isOpening = true
                            failure = null
                            scope.launch {
                                try {
                                    api.openComputerSetup(step.id)
                                } catch (e: LifeError) {
                                    failure = e.reason
                                } finally {
                                    isOpening = false
                                }
                            }
                        }
                    }
                }
            } else null,
        )
        failure?.let { Said(it, isProblem = true) }
    }
    if (isOpen) {
        ComputerStepSheet(app, step.id, opensAtOnce = false, isRepair = step.status == MacStep.Status.Broken) { isOpen = false }
    }
}

private const val BACKUP_SETUP_ID = "backup"
private const val UNDO_MILLIS = 8_000L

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
    val phone = mapOf("notifications" to NotificationManagerCompat.from(app.getApplication<Application>()).areNotificationsEnabled())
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
                if (step.id == BACKUP_SETUP_ID && view != null) {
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

/** Shared Hide/Show row that refreshes `settingsModel` if `hiddenInLife` hasn't loaded yet (#5468). */
@Composable
internal fun HiddenInLifeToggleRow(
    app: App,
    target: HiddenInLifeTarget,
    isHidden: Boolean,
    isEnabled: Boolean,
    title: String? = null,
    subtitle: String? = null,
    onToggled: (() -> Unit)? = null,
) {
    LaunchedEffect(app.hiddenInLife == null) {
        if (app.hiddenInLife == null) app.store.settingsModel.refresh()
    }
    SettingsRow(
        title ?: if (isHidden) "Show in Life" else "Hide in Life",
        subtitle ?: if (isHidden) "Bring back to lists, widgets, and alerts" else "Keep out of lists, widgets, and alerts",
        isEnabled = isEnabled,
    ) {
        if (isHidden) app.showInLife(target) else app.hideInLife(target)
        onToggled?.invoke()
    }
}
