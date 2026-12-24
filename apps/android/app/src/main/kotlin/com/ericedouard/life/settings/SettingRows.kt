package com.ericedouard.life.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.openComputerSetup
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

/** A row that opens something: its name, and what it is now. */
@Composable
fun SettingsRow(title: String, detail: String? = null, isFlagged: Boolean = false, open: () -> Unit) =
    PlainRow(title, detail, Modifier.clickable(role = Role.Button, onClick = open), isFlagged)

/** A row that opens a page of Settings. */
@Composable
fun SettingsRow(app: App, path: SettingsPath, title: String, detail: String? = null, isFlagged: Boolean = false) =
    SettingsRow(title, detail, isFlagged) { app.openSettings(SettingsOpening(listOf(path))) }

@Composable
fun PlainRow(
    title: String, detail: String? = null, modifier: Modifier = Modifier, isFlagged: Boolean = false,
    leading: (@Composable () -> Unit)? = null, trailing: (@Composable () -> Unit)? = null,
) {
    val brand = Brand.current
    // Its words keep the same room above and below, with one line or three, a switch or a button.
    Row(
        modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.heightIn(min = 48.dp).inset,
        Arrangement.spacedBy(16.dp), Alignment.CenterVertically,
    ) {
        leading?.invoke()
        Column(Modifier.weight(1f).padding(vertical = 12.dp)) {
            BasicText(title, style = body(brand.ink))
            detail?.let { BasicText(it, style = small(if (isFlagged) brand.flag else brand.muted)) }
        }
        trailing?.invoke()
    }
}

/** What a row's button does, said with the row's name (`of`) when spoken. */
@Composable
fun RowButton(words: String, of: String, act: () -> Unit) = FilledTonalButton(act, contentPadding = PaddingValues(horizontal = 16.dp)) {
    Text(words, Modifier.semantics { contentDescription = "$words, $of" }, style = small(Color.Unspecified))
}

/** A group's name over its rows. */
@Composable
fun SettingsHeading(words: String) =
    BasicText(words, Modifier.inset.padding(top = 16.dp, bottom = 4.dp).semantics { heading() }, style = heading(Brand.current.ink))

/** The whole row turns its switch. */
@Composable
fun SwitchRow(title: String, detail: String? = null, isOn: Boolean, isEnabled: Boolean = true, set: (Boolean) -> Unit) {
    val haptics = LocalHapticFeedback.current
    val toggle = Modifier.toggleable(isOn, isEnabled, role = Role.Switch) {
        haptics.performHapticFeedback(if (it) HapticFeedbackType.ToggleOn else HapticFeedbackType.ToggleOff)
        set(it)
    }
    PlainRow(title, detail, toggle, trailing = {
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

@Composable
fun CheckRow(title: String, isOn: Boolean, set: (Boolean) -> Unit) =
    PlainRow(title, modifier = Modifier.toggleable(isOn, role = Role.Checkbox, onValueChange = set), leading = { Checkbox(isOn, onCheckedChange = null) })

/** One setting among others: a switch in place, with `detail` under its name; anything else says what it is now and opens. */
@Composable
fun SettingLine(app: App, view: SettingsView, setting: Setting, detail: String? = null) {
    val model = app.store.settingsModel
    val shown = model.shown(setting)
    val isInPlace = setting.control.kind == SettingControl.Kind.Switch && setting.key != SettingsMap.UNLOCK_FROM_PHONE
    Column {
        if (isInPlace && shown != null && setting.isKnown(shown)) {
            SwitchRow(setting.label, detail ?: setting.notYet, isOn = shown.isOn) { model.change(setting, JsonPrimitive(it)) }
        } else {
            SettingsRow(setting.label, listOfNotNull(setting.now(shown), setting.notYet).joinToString("\n").ifEmpty { null }) { app.openSettings(SettingsMap.openingOf(setting)) }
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
                app.pages.open(SettingDetailPage(entry.title, entry.keys))
            }
        }
    }
}

/** Opens one setup step on his computer, where he finishes it, and what came of that. */
class StepOpener(private val app: App, private val scope: CoroutineScope, private val step: String) {
    var said by mutableStateOf<String?>(null)
        private set
    var isRefused by mutableStateOf(false)
        private set
    private var isOpening = false

    fun open() {
        val api = app.store.api()
        if (api == null || isOpening) return
        isOpening = true
        said = "Opening it on your computer…"
        isRefused = false
        scope.launch {
            try {
                api.openComputerSetup(step)
                said = "Open on your computer. Finish it there."
            } catch (e: LifeError) {
                said = e.reason
                isRefused = true
            } finally {
                isOpening = false
            }
        }
    }
}

@Composable
internal fun rememberOpener(app: App, step: String): StepOpener {
    val scope = rememberCoroutineScope()
    return remember(app, step) { StepOpener(app, scope, step) }
}

/** A step's one button. */
@Composable
fun OnComputer(app: App, step: String, button: String, isPrimary: Boolean) {
    val opener = rememberOpener(app, step)
    Pill(button, primary = isPrimary, Modifier.inset.padding(vertical = 4.dp), onClick = opener::open)
    opener.said?.let { Said(it, isProblem = opener.isRefused) }
}

/** A step among others: what it is now, what it is for while it asks for something, and a button that opens it there. */
@Composable
fun StepRow(app: App, view: SettingsView, step: MacStep) {
    val opener = rememberOpener(app, step.id)
    val detail = listOfNotNull(view.word(step), step.caption.takeIf { step.needsHim }).joinToString("\n")
    val canOpen = step.needsHim || step.canOpen
    Column {
        PlainRow(
            step.label, detail.ifEmpty { null }, isFlagged = step.status == MacStep.Status.Broken,
            trailing = if (canOpen) { { RowButton(if (step.needsHim) "Set up" else "Open", step.label, opener::open) } } else null,
        )
        opener.said?.let { Said(it, isProblem = opener.isRefused) }
    }
}
