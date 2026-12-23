package com.ericedouard.life.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.ericedouard.life.ui.Brand
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/** A value with parts, drawn from the shape Life gives: every field edits one draft, and Save alone writes it, whole. */
@Composable
internal fun Structured(model: SettingsModel, setting: Setting, editor: SettingEditor, shown: JsonElement) {
    var draft by rememberSaveable(setting.value, stateSaver = Saver({ it.toString() }, { Json.parseToJsonElement(it) })) {
        mutableStateOf(if (shown == JsonNull) editor.emptyValue else shown)
    }
    Shape(editor, setting.label, draft) { draft = it }
    if (draft != shown) Save { model.change(setting, draft) }
}

@Composable
private fun Shape(editor: SettingEditor, label: String, value: JsonElement, change: (JsonElement) -> Unit) {
    when (editor.kind) {
        SettingEditor.Kind.Text, SettingEditor.Kind.Number -> TypedPart(editor, label, value, change)
        SettingEditor.Kind.Boolean -> SwitchRow(label, isOn = value.isOn) { change(JsonPrimitive(it)) }
        SettingEditor.Kind.Choice -> Column(Modifier.selectableGroup()) {
            editor.choices.forEach { ChoiceRow(it, it == value.text) { change(JsonPrimitive(it)) } }
        }
        SettingEditor.Kind.Object -> editor.fields.filter { !it.editor.isLiteralChoice }.forEach { field ->
            val held = value.parts[field.key]
            if (field.editor.kind !in DRAWS_ITS_LABEL) SettingsHeading(field.label)
            if (field.required || held != null) {
                Shape(field.editor, field.label, held ?: field.editor.emptyValue) { change(value.with(field.key, it)) }
                if (!field.required) Small("Remove ${field.label}") { change(value.with(field.key, null)) }
            } else {
                Small("Add ${field.label}") { change(value.with(field.key, field.editor.emptyValue)) }
            }
        }
        SettingEditor.Kind.Map -> MapPart(editor, value, change)
        SettingEditor.Kind.List -> {
            val item = editor.items ?: return
            value.items.forEachIndexed { index, held ->
                Shape(item, "$label ${index + 1}", held) { next -> change(JsonArray(value.items.toMutableList().also { it[index] = next })) }
                Small("Remove $label ${index + 1}") { change(JsonArray(value.items.filterIndexed { at, _ -> at != index })) }
            }
            Small("Add") { change(JsonArray(value.items + item.emptyValue)) }
        }
        SettingEditor.Kind.Union -> {
            val now = editor.variants.firstOrNull { it.acceptsVariant(value) } ?: editor.variants.firstOrNull() ?: return
            Column(Modifier.selectableGroup()) {
                editor.variants.forEach { variant ->
                    ChoiceRow(variant.variantLabel, variant == now) { if (variant != now) change(variant.emptyValue) }
                }
            }
            Shape(now, label, value, change)
        }
        SettingEditor.Kind.Unknown -> Said("This part can’t be changed here. Ask Life to change it.")
    }
}

private val DRAWS_ITS_LABEL = setOf(SettingEditor.Kind.Text, SettingEditor.Kind.Number, SettingEditor.Kind.Boolean)

@Composable
private fun MapPart(editor: SettingEditor, value: JsonElement, change: (JsonElement) -> Unit) {
    val item = editor.items ?: return
    for (name in value.parts.keys.sorted()) {
        if (item.kind !in DRAWS_ITS_LABEL) SettingsHeading(name)
        Shape(item, name, value.parts.getValue(name)) { change(value.with(name, it)) }
        Small("Remove $name") { change(value.with(name, null)) }
    }
    val names = editor.keys
    if (names != null) {
        names.filter { it !in value.parts }.forEach { Small("Add $it") { change(value.with(it, item.emptyValue)) } }
        return
    }
    val added = rememberTextFieldState()
    SettingField(added, "Name", isOneLine = true)
    val name = added.text.trim().toString()
    if (name.isNotEmpty() && name !in value.parts) {
        Small("Add $name") {
            change(value.with(name, item.emptyValue))
            added.clearText()
        }
    }
}

/** What he types is kept as typed ("1." on its way to 1.5) while it still means the draft's value. */
@Composable
private fun TypedPart(editor: SettingEditor, label: String, value: JsonElement, change: (JsonElement) -> Unit) {
    val isNumber = editor.kind == SettingEditor.Kind.Number
    var words by remember { mutableStateOf(wordsOf(value).orEmpty()) }
    TextField(
        if (partOf(words, isNumber) == value) words else wordsOf(value).orEmpty(),
        { words = it; change(partOf(it, isNumber)) },
        Modifier.fillMaxWidth().inset.padding(vertical = 4.dp), label = { Text(label) },
        keyboardOptions = KeyboardOptions(keyboardType = if (isNumber) KeyboardType.Decimal else KeyboardType.Text),
        shape = RoundedCornerShape(Brand.control), colors = fieldColors(),
    )
}

/** Words that aren't a number go as typed, for Life to refuse with its reason. */
internal fun partOf(words: String, isNumber: Boolean): JsonElement =
    words.trim().takeIf { isNumber }?.toBigDecimalOrNull()?.toDouble()?.takeIf(Double::isFinite)?.let(::settingNumber) ?: JsonPrimitive(words)

@Composable
private fun Small(words: String, act: () -> Unit) = TextButton(act, Modifier.padding(horizontal = 4.dp)) { Text(words) }
