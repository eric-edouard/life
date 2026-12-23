package com.ericedouard.life.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.dictation.DictatedField
import com.ericedouard.life.dictation.DictatedText
import com.ericedouard.life.dictation.FieldDictations
import com.ericedouard.life.dictation.dictated
import com.ericedouard.life.dictation.rememberDictation
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/** A value with parts, drawn from the shape Life gives: every field edits one draft, and Save alone writes it, whole. */
@Composable
internal fun Structured(app: App, setting: Setting, editor: SettingEditor, shown: JsonElement) {
    var draft by rememberSaveable(setting.value, stateSaver = Saver({ it.toString() }, { Json.parseToJsonElement(it) })) {
        mutableStateOf(if (shown == JsonNull) editor.emptyValue else shown)
    }
    Shape(app, setting.key, editor, setting.label, draft) { draft = it }
    if (draft != shown) Save { app.store.settingsModel.change(setting, draft) }
}

/** `at`: where this part is in the setting, which names its fields for dictation. */
@Composable
private fun Shape(app: App, at: String, editor: SettingEditor, label: String, value: JsonElement, change: (JsonElement) -> Unit) {
    when (editor.kind) {
        SettingEditor.Kind.Text, SettingEditor.Kind.Number -> TypedPart(app, at, editor, label, value, change)
        SettingEditor.Kind.Boolean -> SwitchRow(label, isOn = value.isOn) { change(JsonPrimitive(it)) }
        SettingEditor.Kind.Choice -> Column(Modifier.selectableGroup()) {
            editor.choices.forEach { ChoiceRow(it, it == value.text) { change(JsonPrimitive(it)) } }
        }
        SettingEditor.Kind.Object -> editor.fields.filter { !it.editor.isLiteralChoice }.forEach { field ->
            val held = value.parts[field.key]
            if (field.editor.kind !in DRAWS_ITS_LABEL) SettingsHeading(field.label)
            if (field.required || held != null) {
                Shape(app, "$at/${field.key}", field.editor, field.label, held ?: field.editor.emptyValue) { change(value.with(field.key, it)) }
                if (!field.required) Small("Remove ${field.label}") { change(value.with(field.key, null)) }
            } else {
                Small("Add ${field.label}") { change(value.with(field.key, field.editor.emptyValue)) }
            }
        }
        SettingEditor.Kind.Map -> MapPart(app, at, editor, value, change)
        SettingEditor.Kind.List -> {
            val item = editor.items ?: return
            var kept by rememberSaveable { mutableStateOf(ArrayList(rowNames(value.items))) }
            val names: List<String> = if (kept.size == value.items.size) kept else rowNames(value.items)
            value.items.forEachIndexed { index, held ->
                key(names[index]) {
                    Shape(app, "$at/${names[index]}", item, "$label ${index + 1}", held) { next -> change(JsonArray(value.items.toMutableList().also { it[index] = next })) }
                    Small("Remove $label ${index + 1}") {
                        kept = ArrayList(names - names[index])
                        change(JsonArray(value.items.filterIndexed { at, _ -> at != index }))
                    }
                }
            }
            Small("Add") {
                kept = ArrayList(names + rowName(item.emptyValue, names))
                change(JsonArray(value.items + item.emptyValue))
            }
        }
        SettingEditor.Kind.Union -> {
            val now = editor.variants.firstOrNull { it.acceptsVariant(value) } ?: editor.variants.firstOrNull() ?: return
            Column(Modifier.selectableGroup()) {
                editor.variants.forEach { variant ->
                    ChoiceRow(variant.variantLabel, variant == now) { if (variant != now) change(variant.emptyValue) }
                }
            }
            Shape(app, at, now, label, value, change)
        }
        SettingEditor.Kind.Unknown -> Said("This part can’t be changed here. Ask Life to change it.")
    }
}

/** Names a list's rows by what they hold as the page opens, never by their place: what he dictated for one is not offered in the
 * one that took its place. No two are the same. */
internal fun rowNames(rows: List<JsonElement>): List<String> = rows.fold(emptyList<String>()) { names, row -> names + rowName(row, names) }

internal fun rowName(row: JsonElement, taken: List<String>): String {
    val name = row.toString().hashCode().toString(16)
    return generateSequence(1) { it + 1 }.map { if (it == 1) name else "$name+$it" }.first { it !in taken }
}

private val DRAWS_ITS_LABEL = setOf(SettingEditor.Kind.Text, SettingEditor.Kind.Number, SettingEditor.Kind.Boolean)

@Composable
private fun MapPart(app: App, at: String, editor: SettingEditor, value: JsonElement, change: (JsonElement) -> Unit) {
    val item = editor.items ?: return
    for (name in value.parts.keys.sorted()) {
        if (item.kind !in DRAWS_ITS_LABEL) SettingsHeading(name)
        Shape(app, "$at/$name", item, name, value.parts.getValue(name)) { change(value.with(name, it)) }
        Small("Remove $name") { change(value.with(name, null)) }
    }
    val names = editor.keys
    if (names != null) {
        names.filter { it !in value.parts }.forEach { Small("Add $it") { change(value.with(it, item.emptyValue)) } }
        return
    }
    val added = rememberTextFieldState()
    SettingField(added, "Name", isOneLine = true, dictation = rememberDictation(app, FieldDictations.ofField("$at/+name"), added.dictated(), send = null))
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
private fun TypedPart(app: App, at: String, editor: SettingEditor, label: String, value: JsonElement, change: (JsonElement) -> Unit) {
    val isNumber = editor.kind == SettingEditor.Kind.Number
    var typed by remember { mutableStateOf(TextFieldValue(wordsOf(value).orEmpty())) }
    val words = if (partOf(typed.text, isNumber) == value) typed else TextFieldValue(wordsOf(value).orEmpty())
    fun type(new: TextFieldValue) {
        typed = new
        if (new.text != words.text) change(partOf(new.text, isNumber))
    }
    val dictated = DictatedField({ DictatedText.Caret(words.text, words.selection.min, words.selection.max) }) { type(TextFieldValue(it.text, TextRange(it.caret))) }
    FieldBox(if (isNumber) null else rememberDictation(app, FieldDictations.ofField(at), dictated, send = null)) { microphone ->
        TextField(
            words, ::type, Modifier.fillMaxWidth(), label = { Text(label) }, trailingIcon = microphone,
            keyboardOptions = KeyboardOptions(keyboardType = if (isNumber) KeyboardType.Decimal else KeyboardType.Text), colors = fieldColors(),
        )
    }
}

/** Words that aren't a number go as typed, for Life to refuse with its reason. */
internal fun partOf(words: String, isNumber: Boolean): JsonElement =
    words.trim().takeIf { isNumber }?.toBigDecimalOrNull()?.toDouble()?.takeIf(Double::isFinite)?.let(::settingNumber) ?: JsonPrimitive(words)

@Composable
private fun Small(words: String, act: () -> Unit) = TextButton(act, Modifier.padding(horizontal = 4.dp)) { Text(words) }
