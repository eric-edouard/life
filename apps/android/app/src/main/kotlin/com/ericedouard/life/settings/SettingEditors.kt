package com.ericedouard.life.settings

import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldColors
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.dictation.DictationMicKey
import com.ericedouard.life.dictation.DictationStatusBar
import com.ericedouard.life.dictation.bindFieldDictation
import com.ericedouard.life.dictation.consumeDictationLanded
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.rememberLandedWords
import com.ericedouard.life.ui.shows
import com.ericedouard.life.unlock.UnlockPage
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.ui.res.painterResource
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.phone.ComputerStepSheet
import com.ericedouard.life.settings.privacy.GoogleSignIn
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import com.ericedouard.life.settings.agents.AISelection
import com.ericedouard.life.settings.agents.AgentMenu
import com.ericedouard.life.settings.ai.OpenRouterModelPickerDialog
import com.ericedouard.life.settings.ai.OpenRouterPickerJob
import com.ericedouard.life.settings.ai.agentOpenRouterOptions
import com.ericedouard.life.settings.ai.stepped
import com.ericedouard.life.settings.ai.typedNumber

/** One setting whole: its control, why a change was not kept, its default with the way back, and what it does. `isNamed`
 * when its page doesn't already carry its name; `hasAbout`: what it is and does under it. */
@Composable
fun SettingEditorOf(
    app: App,
    view: SettingsView,
    setting: Setting,
    isNamed: Boolean,
    hasAbout: Boolean = !isNamed,
    onPick: ((JsonElement) -> Unit)? = null,
) {
    val model = app.store.settingsModel
    val shown = model.shown(setting)
    val isSwitch = setting.control.kind == SettingControl.Kind.Switch
    if (isNamed && !(isSwitch && shown != null && setting.isKnown(shown))) SettingsHeading(setting.label)
    if (setting.notYet == null) DestinationAccessLine.lead(setting, shown, hasAbout)?.let { Said(it) }
    when {
        // A control that does nothing on Android yet isn't shown.
        setting.notYet != null -> {}
        // Not known: it says so (and why, when the voice server didn't answer), never the old value, and asks Life again.
        shown == null -> {
            Said(Setting.CANT_TELL)
            TryAgain(app, "Check again")
        }
        !setting.isKnown(shown) -> Said(if (setting.isVoiceUnavailable) Setting.VOICE_UNAVAILABLE else Setting.CANT_TELL)
        setting.key == SettingsMap.UNLOCK_FROM_PHONE -> Pill(
            if (shown.isOn) "Manage Unlock" else "Set up Unlock",
            primary = !shown.isOn,
            Modifier.inset.padding(vertical = 4.dp),
        ) { app.pages.open(UnlockPage) }
        else -> Control(app, setting, shown, onPick)
    }
    setting.notYet?.let { Said(it) }
    Standing(app, view, setting)
    if (setting.key in DestinationAccessLine.keys && shown != null) DestinationAccessRow(app, setting, shown)
    if (setting.notYet == null && shown != null && setting.isKnown(shown)) Default(model, setting, shown)
    if (hasAbout) setting.about?.let { About(it) }
}

/** Whether Life reaches what `setting` names, checked as its page opens and again each time he comes back to it, with the
 * one step that repairs it. What was last checked stays until the next answer. */
@Composable
private fun DestinationAccessRow(app: App, setting: Setting, shown: JsonElement) {
    /** The last answer, and the value it is about: it says nothing of another account or list. */
    var checked by remember(setting.key, setting.readFrom) { mutableStateOf<Pair<JsonElement, DestinationAccess>?>(null) }
    var fixing by remember(setting.key) { mutableStateOf<DestinationAccessLine.Fix?>(null) }

    // A pick on its way is checked once the computer holds it.
    if (fixing == null && shown == setting.value) key(shown, app.thread.outOfReachSince == null) {
        WhileInFront {
            val held = try {
                app.store.api()?.takeIf { it.pairingId == setting.readFrom }?.readSetting(setting.key)
            } catch (_: LifeError) {
                null
            }
            currentCoroutineContext().ensureActive()
            // Unread, changed elsewhere since, or an older computer: not known, never a missing permission.
            checked = shown to (held?.takeIf { it.value == shown }?.destinationAccess ?: DestinationAccess())
        }
    }

    val line = DestinationAccessLine.of(setting.key, shown, checked?.takeIf { it.first == shown }?.second) ?: return
    val fix = line.fix
    PlainRow(
        line.title, line.detail, isFlagged = line.isFlagged,
        trailing = when {
            fix != null -> { { RowButton(if (fix is DestinationAccessLine.Fix.SignIn) "Sign in" else "Allow", (fix as? DestinationAccessLine.Fix.SignIn)?.address ?: line.title) { fixing = fix } } }
            line.isWritable -> { { Icon(painterResource(R.drawable.ic_tick), contentDescription = null, tint = Brand.current.ok, modifier = Modifier.size(20.dp)) } }
            else -> null
        },
    )
    when (val now = fixing) {
        is DestinationAccessLine.Fix.SignIn -> GoogleSignIn(app, now.address, asksAgain = true) { fixing = null }
        is DestinationAccessLine.Fix.AtComputer -> ComputerStepSheet(app, now.step, opensAtOnce = true) { fixing = null }
        null -> {}
    }
}

@Composable
private fun Control(app: App, setting: Setting, shown: JsonElement, onPick: ((JsonElement) -> Unit)? = null) {
    val model = app.store.settingsModel
    when {
        setting.menuChoices != null || setting.control.kind == SettingControl.Kind.Pills -> Choices(model, setting, shown, onPick)
        else -> when (setting.control.kind) {
            SettingControl.Kind.Switch -> SwitchRow(setting.label, isOn = shown.isOn) { model.change(setting, JsonPrimitive(it)) }
            SettingControl.Kind.Stepper -> Stepper(model, setting, shown)
            SettingControl.Kind.Text, SettingControl.Kind.Number -> Typed(model, setting, shown, app.dictationHost)
            SettingControl.Kind.Date -> Day(model, setting, shown)
            SettingControl.Kind.List -> Items(model, setting, shown, app.dictationHost)
            SettingControl.Kind.Multi -> setting.control.options.forEach { option ->
                CheckRow(setting.words(JsonPrimitive(option)) ?: option, JsonPrimitive(option) in shown.items) { isOn ->
                    model.changePart(setting) { setting.withOption(it, option, isOn) }
                }
            }
            SettingControl.Kind.Page -> setting.control.editor?.let { Structured(model, setting, it, shown) } ?: Now(setting, shown)
            // Heard and picked on its own page.
            SettingControl.Kind.Voice -> SettingsRow(setting.label, null) { app.openSettings(SettingsMap.openingOf(setting)) }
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
internal fun Default(model: SettingsModel, setting: Setting, shown: JsonElement) {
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
internal fun About(info: Setting.Info) {
    for ((title, words) in listOf("What it is" to info.what, "What changes" to info.effect, "Usual choice" to info.default)) {
        SettingsHeading(title)
        Said(words)
    }
    info.note?.let { Said(it) }
}

/** One of Life's named choices. A value it no longer offers is said, not guessed. */
@Composable
private fun Choices(model: SettingsModel, setting: Setting, shown: JsonElement, onPick: ((JsonElement) -> Unit)? = null) {
    val choices = setting.choices.orEmpty()
    if (choices.any { it.agent != null }) return AgentChoices(model, setting, choices, shown)
    if (choices.none { it.value == shown }) Now(setting, shown)
    Column(Modifier.selectableGroup()) {
        choices.forEach { ChoiceRow(it.label, it.value == shown) { onPick?.invoke(it.value) ?: model.change(setting, it.value) } }
    }
}

/** An account, its model and how hard it thinks: a draft until Save, for Life takes one whole choice. */
@Composable
private fun AgentChoices(model: SettingsModel, setting: Setting, choices: List<Setting.Choice>, shown: JsonElement) {
    var draft by remember(setting.value, choices) { mutableStateOf<AgentMenu?>(null) }
    var pendingAcceptsRetention by remember(setting.value, choices) { mutableStateOf<String?>(null) }
    val menu = draft ?: remember(shown, choices) { AgentMenu.of(choices, shown) }
    if (menu.account == null && menu.selected == null) Said("Your previous choice is unavailable. Choose a provider.", isProblem = true)
    SettingsHeading("Provider")
    Column(Modifier.selectableGroup()) {
        menu.accounts.forEach { choice ->
            val id = choice.agent?.instanceId
            ChoiceRow(choice.agent?.account ?: choice.label, id == menu.account && (id != null || menu.selected == JsonNull)) {
                draft = menu.chooseAccount(id)
                pendingAcceptsRetention = null
            }
        }
    }
    ModelChoices(menu, openRouterModels = model.view?.openRouterModels.orEmpty()) { next, accepts ->
        draft = next
        pendingAcceptsRetention = accepts
    }
    val picked = draft?.draft?.let { if (setting.key == SettingsMap.ASK_LIFE_AI) AISelection.forAskLife(it) else it } ?: return
    if (picked != shown) Save {
        model.change(
            setting,
            picked,
            isConfirmed = pendingAcceptsRetention != null,
            acceptsRetention = pendingAcceptsRetention,
        )
    }
}

/** The model of `menu`'s account and how hard it thinks. What he leaves open stays the account's own. */
@Composable
internal fun ModelChoices(
    menu: AgentMenu,
    openRouterModels: List<OpenRouterCatalogModel> = emptyList(),
    isOpenRouterPaused: Boolean = false,
    openPickerNow: Boolean = false,
    onPickerOpened: () -> Unit = {},
    edit: (AgentMenu, acceptsRetention: String?) -> Unit,
) {
    val account = menu.account ?: return
    if (account == "pi") {
        val agentOptions = remember(menu.models, openRouterModels) { agentOpenRouterOptions(menu.models, openRouterModels) }
        val pickerModels = remember(agentOptions) { agentOptions.map { it.catalog } }
        val currentOption = agentOptions.firstOrNull { it.modelId == menu.model }
        val currentName = when {
            menu.model == null -> "Default model"
            currentOption != null ->
                if (currentOption.catalog.retention == OpenRouterRetention.Unknown) "${currentOption.catalog.name} · Couldn’t check"
                else currentOption.catalog.name
            else -> "${menu.model} · Couldn’t check"
        }
        var picking by remember { mutableStateOf(false) }
        LaunchedEffect(openPickerNow) {
            if (openPickerNow && pickerModels.isNotEmpty()) {
                picking = true
                onPickerOpened()
            }
        }
        SettingsRow("Model", currentName, isEnabled = pickerModels.isNotEmpty()) { picking = true }
        if (picking && pickerModels.isNotEmpty()) {
            OpenRouterModelPickerDialog(
                models = pickerModels,
                currentId = currentOption?.catalog?.id,
                job = OpenRouterPickerJob.Agents,
                isDefaultSelected = menu.model == null,
                isCurrentPaused = isOpenRouterPaused,
                onPick = { picked, acceptsRetention ->
                    val matched = agentOptions.firstOrNull { it.catalog.id == picked.id } ?: return@OpenRouterModelPickerDialog
                    edit(menu.chooseModel(matched.modelId), acceptsRetention)
                },
                onDismiss = { picking = false },
            )
        }
    } else {
        SettingsHeading("Model")
        Column(Modifier.selectableGroup()) {
            ChoiceRow("Default model", menu.model == null) { edit(menu.chooseDefaultModel(account), null) }
            menu.models.forEach { ChoiceRow(it.model, it.modelId == menu.model) { edit(menu.chooseModel(it.modelId), null) } }
            // One he chose and the account no longer offers.
            menu.model?.takeIf { held -> menu.models.none { it.modelId == held } }?.let { ChoiceRow(it, isPicked = true) {} }
        }
    }
    val model = menu.model ?: return
    val efforts = menu.efforts.filter { it.agent?.effort != null }
    if (efforts.isEmpty()) return
    SettingsHeading("Thinking effort")
    Column(Modifier.selectableGroup()) {
        if (menu.efforts.size > 1) ChoiceRow("Default", efforts.none { it.value == menu.selected }) { edit(menu.chooseModel(model), null) }
        efforts.forEach { ChoiceRow(it.agent?.effort.orEmpty(), it.value == menu.selected) { edit(menu.chooseEffort(it.value), null) } }
    }
}

@Composable
private fun Stepper(model: SettingsModel, setting: Setting, shown: JsonElement) {
    val range = setting.numbers ?: return Now(setting, shown)
    val number = shown.amount ?: 0.0
    StepperRow(setting.words(settingNumber(number)) ?: Setting.NOT_SET, null, setting.label, { stepped(number, it, range) != number }) {
        model.change(setting, settingNumber(stepped(number, it, range)))
    }
    if (range.endInclusive - range.start >= MANY_STEPS) AnyNumber("Any number", setting, number) { model.change(setting, it) }
}

/** From here on a number is typed too, not only stepped to. */
private const val MANY_STEPS = 100

/** A number of his own, within what `setting` takes; what is wrong with it is said before anything is sent. */
@Composable
internal fun AnyNumber(label: String, setting: Setting, now: Double?, send: (JsonElement) -> Unit) {
    val held = now?.let { settingNumber(it).content }.orEmpty()
    val field = rememberSaveable(held, saver = TextFieldState.Saver) { TextFieldState(held) }
    SettingField(field, setting.unit?.let { "$label (${it.word})" } ?: label, isNumber = true)
    val words = field.text.trim().toString()
    if (words.isEmpty() || words == held) return
    val number = typedNumber(words)
    val range = setting.numbers
    when {
        number == null -> Said("Type a number, like 20 or 12.50.", isProblem = true)
        range != null && number !in range ->
            Said("Between ${settingNumber(range.start).content} and ${settingNumber(range.endInclusive).content}.", isProblem = true)
        else -> Save { send(settingNumber(number)) }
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
private fun Typed(model: SettingsModel, setting: Setting, shown: JsonElement, dictationHost: DictationHost) {
    val field = rememberSaveable(setting.value, saver = TextFieldState.Saver) { TextFieldState(wordsOf(shown).orEmpty()) }
    val isNumber = setting.control.kind == SettingControl.Kind.Number
    SettingField(
        field,
        setting.unit?.let { "${setting.label} (${it.word})" } ?: setting.label,
        isNumber,
        dictationHost = dictationHost.takeUnless { isNumber },
        dictationTarget = "setting:${setting.key}".takeUnless { isNumber },
    )
    Save { model.change(setting, setting.typed(field.text.toString())) }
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

/**
 * Replaces `original` in `current` without blindly trusting `indexHint`: prefers `indexHint` when it still holds
 * `original`, falls back to finding `original` in the fresh list, and returns `null` if it was concurrently removed.
 */
internal fun replaceListItem(
    current: JsonElement,
    original: JsonElement,
    replacement: String,
    indexHint: Int,
): JsonElement? {
    val list = current.items
    val targetIndex = when {
        indexHint in list.indices && list[indexHint] == original -> indexHint
        else -> list.indexOfFirst { it == original }
    }
    if (targetIndex < 0) return null
    return JsonArray(list.toMutableList().also { it[targetIndex] = JsonPrimitive(replacement) })
}

/** Free words, one row each, with add, edit in place, and remove. */
@Composable
private fun Items(model: SettingsModel, setting: Setting, shown: JsonElement, dictationHost: DictationHost) {
    var editingIndex by remember(setting.key, shown) { mutableStateOf<Int?>(null) }
    var editingOriginal by remember(setting.key, shown) { mutableStateOf<JsonElement?>(null) }
    var activeField by remember(setting.key, shown) { mutableStateOf("add") }
    LaunchedEffect(editingIndex) {
        activeField = if (editingIndex != null) "edit:$editingIndex" else "add"
    }
    val editState = rememberTextFieldState()
    if (shown.items.isEmpty()) Said("None yet")
    shown.items.forEachIndexed { index, item ->
        val words = setting.words(item).orEmpty()
        if (editingIndex == index) {
            SettingField(
                editState,
                "Edit item in ${setting.label}",
                dictationHost = dictationHost,
                dictationTarget = "setting:${setting.key}:edit",
                isDictationActive = activeField == "edit:$index",
                onFocused = { activeField = "edit:$index" },
            )
            val updated = editState.text.trim().toString()
            Row(Modifier.inset.padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton({
                    editingIndex = null
                    editingOriginal = null
                }) { Text("Cancel") }
                if (updated.isNotEmpty() && updated != words) {
                    Pill("Save", primary = true) {
                        val original = editingOriginal ?: item
                        model.changePart(setting, kept = {
                            editingIndex = null
                            editingOriginal = null
                        }) { current ->
                            replaceListItem(current, original, updated, index) ?: current
                        }
                    }
                }
            }
        } else {
            PlainRow(words, trailing = {
                Row {
                    TextButton({
                        editState.setTextAndPlaceCursorAtEnd(words)
                        editingIndex = index
                        editingOriginal = item
                    }) {
                        Text("Edit", Modifier.semantics { contentDescription = "Edit $words" })
                    }
                    TextButton({ model.changePart(setting) { it.with(item, isIn = false) } }) {
                        Text("Remove", Modifier.semantics { contentDescription = "Remove $words" })
                    }
                }
            })
        }
    }
    val added = rememberTextFieldState()
    SettingField(
        added,
        "Add to ${setting.label}",
        dictationHost = dictationHost,
        dictationTarget = "setting:${setting.key}:add",
        isDictationActive = activeField == "add",
        onFocused = { activeField = "add" },
    )
    val word = added.text.trim().toString()
    if (word.isNotEmpty()) {
        Pill("Add", primary = true, Modifier.inset.padding(vertical = 4.dp)) {
            // The word stays in the field until Life keeps it.
            model.changePart(setting, kept = { if (added.text.trim().toString() == word) added.clearText() }) { it.with(JsonPrimitive(word), isIn = true) }
        }
    }
}

@Composable
fun Save(save: () -> Unit) = Pill("Save", primary = true, Modifier.inset.padding(vertical = 8.dp), onClick = save)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingField(
    state: TextFieldState,
    label: String,
    isNumber: Boolean = false,
    isOneLine: Boolean = isNumber,
    dictationHost: DictationHost? = null,
    dictationTarget: String? = null,
    isDictationActive: Boolean = true,
    onFocused: (() -> Unit)? = null,
) {
    val focusModifier = if (onFocused != null) {
        Modifier.onFocusChanged { if (it.isFocused) onFocused() }
    } else Modifier
    val canDictate = dictationHost != null && dictationTarget != null && !isNumber
    val landedWords = rememberLandedWords(state.text.toString(), isOneLine)
    val fadesWords = !isReducedMotion
    val fieldDictation = bindFieldDictation(
        dictationHost = if (canDictate) dictationHost else null,
        dictationTarget = dictationTarget,
        isActive = isDictationActive,
    ) { dictation, landed, target ->
        consumeDictationLanded(
            dictation, landed, state, expectedTarget = target,
            onInserted = { landedWords.land(it, state.text.toString(), fadesWords) },
        )
    }
    val isOwnerActive = fieldDictation.isOwnerActive
    if (!canDictate || dictationHost == null) {
        TextField(
            state, Modifier.fillMaxWidth().inset.padding(vertical = 4.dp).then(focusModifier), label = { Text(label) },
            lineLimits = if (isOneLine) TextFieldLineLimits.SingleLine else TextFieldLineLimits.MultiLine(maxHeightInLines = 6),
            keyboardOptions = KeyboardOptions(keyboardType = if (isNumber) KeyboardType.Decimal else KeyboardType.Text),
            shape = RoundedCornerShape(Brand.panel), colors = fieldColors(),
        )
        return
    }
    Column(Modifier.fillMaxWidth().inset.padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (isOwnerActive) DictationStatusBar(dictationHost.dictation)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.Bottom) {
            // Material's own field, taken apart: the fade belongs to its words alone, inside its label and padding.
            val lines = if (isOneLine) TextFieldLineLimits.SingleLine else TextFieldLineLimits.MultiLine(maxHeightInLines = 6)
            val interaction = remember { MutableInteractionSource() }
            val ink = MaterialTheme.colorScheme.onSurface
            val frame = TextFieldDefaults.decorator(
                state, enabled = true, lines, outputTransformation = null, interaction, label = { Text(label) }, colors = fieldColors(),
                container = {
                    TextFieldDefaults.Container(
                        enabled = true, isError = false, interaction, colors = fieldColors(), shape = RoundedCornerShape(Brand.panel),
                    )
                },
            )
            BasicTextField(
                state,
                Modifier.weight(1f).then(focusModifier).then(fieldDictation.modifier)
                    .defaultMinSize(TextFieldDefaults.MinWidth, TextFieldDefaults.MinHeight),
                textStyle = LocalTextStyle.current.copy(color = ink), cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text), lineLimits = lines,
                onTextLayout = { landedWords.layout = it }, interactionSource = interaction, scrollState = landedWords.scroll,
                decorator = { words -> frame.Decoration { Box(Modifier.shows(landedWords)) { words() } } },
            )
            if (isOwnerActive) DictationMicKey(dictationHost.dictation)
        }
    }
}

/** A quiet fill, no line under it. */
@Composable
internal fun fieldColors(): TextFieldColors {
    val brand = Brand.current
    return TextFieldDefaults.colors(
        focusedContainerColor = brand.tint, unfocusedContainerColor = brand.tint,
        focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
    )
}
