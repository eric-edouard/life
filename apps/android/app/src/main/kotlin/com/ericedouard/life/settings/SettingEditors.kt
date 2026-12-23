package com.ericedouard.life.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldColors
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.dictation.DictationInField
import com.ericedouard.life.dictation.DictationKey
import com.ericedouard.life.dictation.DictationLine
import com.ericedouard.life.dictation.FieldDictations
import com.ericedouard.life.dictation.dictated
import com.ericedouard.life.dictation.rememberDictation
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/** One setting whole: its control, why a change was not kept, its default with the way back, and what it does. `isNamed`
 * when its page doesn't already carry its name. */
@Composable
fun SettingEditorOf(app: App, view: SettingsView, setting: Setting, isNamed: Boolean) {
    val model = app.store.settingsModel
    val shown = model.shown(setting)
    val isSwitch = setting.control.kind == SettingControl.Kind.Switch
    if (isNamed && !(isSwitch && shown != null && setting.isKnown(shown))) SettingsHeading(setting.label)
    if (setting.notYet == null) setting.caption?.let { Said(it) }
    when {
        // Not known: it says so, never the old value, and asks Life again.
        shown == null -> {
            Said(Setting.CANT_TELL)
            TryAgain(app, "Check again")
        }
        !setting.isKnown(shown) -> Said(Setting.CANT_TELL)
        setting.key == SettingsMap.UNLOCK_FROM_PHONE && !shown.isOn -> Said("Android can’t unlock your computer yet.")
        else -> Control(app, setting, shown)
    }
    setting.notYet?.let { Said(it) }
    Standing(app, view, setting)
    if (shown != null && setting.isKnown(shown)) Default(model, setting, shown)
    if (!isNamed) setting.about?.let { About(it) }
}

@Composable
private fun Control(app: App, setting: Setting, shown: JsonElement) {
    val model = app.store.settingsModel
    when {
        setting.menuChoices != null || setting.control.kind == SettingControl.Kind.Pills -> Choices(model, setting, shown)
        else -> when (setting.control.kind) {
            SettingControl.Kind.Switch -> SwitchRow(setting.label, isOn = shown.isOn) { model.change(setting, JsonPrimitive(it)) }
            SettingControl.Kind.Stepper -> Stepper(model, setting, shown)
            SettingControl.Kind.Text, SettingControl.Kind.Number -> Typed(app, setting, shown)
            SettingControl.Kind.Date -> Day(model, setting, shown)
            SettingControl.Kind.List -> Items(app, setting, shown)
            SettingControl.Kind.Multi -> setting.control.options.forEach { option ->
                CheckRow(setting.words(JsonPrimitive(option)) ?: option, JsonPrimitive(option) in shown.items) { isOn ->
                    model.changePart(setting) { setting.withOption(it, option, isOn) }
                }
            }
            SettingControl.Kind.Page -> setting.control.editor?.let { Structured(app, setting, it, shown) } ?: Now(setting, shown)
            SettingControl.Kind.Pills, SettingControl.Kind.Unknown -> Now(setting, shown)
        }
    }
}

/** What it is, where nothing here changes it. */
@Composable
private fun Now(setting: Setting, shown: JsonElement) {
    setting.now(shown)?.let { Said("Now: $it") }
}

@Composable
private fun Default(model: SettingsModel, setting: Setting, shown: JsonElement) {
    val differs = setting.differs(shown)
    if (!differs && setting.menuChoices != null) return
    Column {
        Said("Default: ${setting.defaultWords}")
        if (differs) {
            TextButton({ model.change(setting, JsonNull) }, Modifier.padding(horizontal = 4.dp)) {
                Text("Use default", Modifier.semantics { contentDescription = "Use default for ${setting.label}" })
            }
        }
    }
}

@Composable
private fun About(info: Setting.Info) {
    for ((title, words) in listOf("What it is" to info.what, "What changes" to info.effect, "Usual choice" to info.default)) {
        SettingsHeading(title)
        Said(words)
    }
    info.note?.let { Said(it) }
}

/** One of Life's named choices. A value it no longer offers is said, not guessed. */
@Composable
private fun Choices(model: SettingsModel, setting: Setting, shown: JsonElement) {
    val choices = setting.choices.orEmpty()
    if (choices.any { it.agent != null }) return AgentChoices(model, setting, choices, shown)
    if (choices.none { it.value == shown }) Now(setting, shown)
    Column(Modifier.selectableGroup()) {
        choices.forEach { ChoiceRow(it.label, it.value == shown) { model.change(setting, it.value) } }
    }
}

/** Provider, then model, then thinking effort: a draft until Save. */
@Composable
private fun AgentChoices(model: SettingsModel, setting: Setting, choices: List<Setting.Choice>, shown: JsonElement) {
    var draft by remember(setting.value, choices) { mutableStateOf<AgentMenu?>(null) }
    val menu = draft ?: remember(shown, choices) { AgentMenu.of(choices, shown) }
    if (menu.account == null && menu.selected == null) Said("Your previous choice is unavailable. Choose a provider.", isProblem = true)
    SettingsHeading("Provider")
    Column(Modifier.selectableGroup()) {
        menu.accounts.forEach { choice ->
            val id = choice.agent?.instanceId
            ChoiceRow(choice.agent?.account ?: choice.label, id == menu.account && (id != null || menu.selected == JsonNull)) {
                draft = menu.chooseAccount(id)
            }
        }
    }
    if (menu.account != null) {
        SettingsHeading("Model")
        Column(Modifier.selectableGroup()) {
            menu.models.forEach { ChoiceRow(it.model, it.modelId == menu.model) { draft = menu.chooseModel(it.modelId) } }
        }
    }
    if (menu.efforts.any { it.agent?.effort != null }) {
        SettingsHeading("Thinking effort")
        Column(Modifier.selectableGroup()) {
            menu.efforts.forEach { ChoiceRow(it.agent?.effort ?: "Default", it.value == menu.selected) { draft = menu.chooseEffort(it.value) } }
        }
    }
    val picked = menu.selected
    if (draft == null || picked == shown) return
    if (picked == null) Said("Choose a model${if (menu.model != null) " effort" else ""} to save this.")
    else Save { model.change(setting, picked) }
}

@Composable
private fun Stepper(model: SettingsModel, setting: Setting, shown: JsonElement) {
    val range = setting.numbers ?: return Now(setting, shown)
    val number = shown.amount ?: 0.0
    StepperRow(setting.words(settingNumber(number)) ?: Setting.NOT_SET, null, setting.label, { number + it in range }) {
        model.change(setting, settingNumber(number + it))
    }
}

/** A number with less and more beside it, named `of` when spoken. */
@Composable
internal fun StepperRow(title: String, detail: String?, of: String, canStep: (Int) -> Boolean, step: (Int) -> Unit) =
    PlainRow(title, detail, trailing = {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for ((by, sign, spoken) in listOf(Triple(-1, "−", "Less"), Triple(1, "+", "More"))) {
                FilledTonalIconButton({ step(by) }, enabled = canStep(by)) {
                    Text(sign, Modifier.semantics { contentDescription = "$spoken, $of" }, style = body(Color.Unspecified))
                }
            }
        }
    })

/** Words or a number. What he typed stays until Life holds another value, so a refusal loses nothing. */
@Composable
private fun Typed(app: App, setting: Setting, shown: JsonElement) {
    val model = app.store.settingsModel
    val field = rememberSaveable(setting.value, saver = TextFieldState.Saver) { TextFieldState(wordsOf(shown).orEmpty()) }
    val isNumber = setting.control.kind == SettingControl.Kind.Number
    fun save() = model.change(setting, setting.typed(field.text.toString()))
    SettingField(
        field, setting.unit?.let { "${setting.label} (${it.word})" } ?: setting.label, isNumber,
        dictation = if (isNumber) null else rememberDictation(app, FieldDictations.ofField(setting.key), field.dictated(), ::save),
    )
    Save(::save)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Day(model: SettingsModel, setting: Setting, shown: JsonElement) = key(setting.value) {
    val state = rememberDatePickerState(initialSelectedDateMillis = millisOfDay(shown.text))
    DatePicker(state, title = null, colors = DatePickerDefaults.colors(containerColor = Color.Transparent))
    state.selectedDateMillis?.let { picked -> Save { model.change(setting, JsonPrimitive(dayOfMillis(picked))) } }
}

/** The calendar counts days from midnight in UTC, whatever his zone: the day he picks is the day written. */
internal fun millisOfDay(day: String?): Long? =
    runCatching { LocalDate.parse(day).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() }.getOrNull()

internal fun dayOfMillis(millis: Long): String = Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate().toString()

/** Free words, one row each. */
@Composable
private fun Items(app: App, setting: Setting, shown: JsonElement) {
    val model = app.store.settingsModel
    if (shown.items.isEmpty()) Said("None yet")
    for (item in shown.items) {
        val words = setting.words(item).orEmpty()
        PlainRow(words, trailing = {
            TextButton({ model.changePart(setting) { it.with(item, isIn = false) } }) {
                Text("Remove", Modifier.semantics { contentDescription = "Remove $words" })
            }
        })
    }
    val added = rememberTextFieldState()
    fun add() {
        val word = added.text.trim().toString()
        if (word.isEmpty()) return
        // The word stays in the field until Life keeps it.
        model.changePart(setting, kept = { if (added.text.trim().toString() == word) added.clearText() }) { it.with(JsonPrimitive(word), isIn = true) }
    }
    SettingField(added, "Add to ${setting.label}", dictation = rememberDictation(app, FieldDictations.ofField("${setting.key}/add"), added.dictated(), ::add))
    if (added.text.isNotBlank()) Pill("Add", primary = true, Modifier.inset.padding(vertical = 4.dp), onClick = ::add)
}

@Composable
fun Save(save: () -> Unit) = Pill("Save", primary = true, Modifier.inset.padding(vertical = 8.dp), onClick = save)

/** `dictation`: null where he only types, as a number or a search. */
@Composable
fun SettingField(
    state: TextFieldState, label: String, isNumber: Boolean = false, isOneLine: Boolean = isNumber, dictation: DictationInField? = null,
) = FieldBox(dictation) { microphone ->
    TextField(
        state, Modifier.fillMaxWidth(), label = { Text(label) }, trailingIcon = microphone,
        lineLimits = if (isOneLine) TextFieldLineLimits.SingleLine else TextFieldLineLimits.MultiLine(maxHeightInLines = 6),
        keyboardOptions = KeyboardOptions(keyboardType = if (isNumber) KeyboardType.Decimal else KeyboardType.Text), colors = fieldColors(),
    )
}

/** One field's fill: what its dictation says, then the field, which draws the microphone it is given at its end. */
@Composable
internal fun FieldBox(dictation: DictationInField?, field: @Composable (microphone: (@Composable () -> Unit)?) -> Unit) =
    Column(Modifier.fillMaxWidth().inset.padding(vertical = 4.dp).background(Brand.current.tint, RoundedCornerShape(Brand.panel))) {
        if (dictation == null) field(null)
        else {
            DictationLine(dictation.app, dictation)
            field { DictationKey(dictation.app, dictation) }
        }
    }

/** No fill of its own (`FieldBox`), no line under it. */
@Composable
internal fun fieldColors(): TextFieldColors {
    return TextFieldDefaults.colors(
        focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent,
        focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
    )
}
