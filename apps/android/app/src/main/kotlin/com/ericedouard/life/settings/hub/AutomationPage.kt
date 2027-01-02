package com.ericedouard.life.settings.hub

import com.ericedouard.life.settings.*

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import kotlin.random.Random
import com.ericedouard.life.settings.privacy.choose

/** What Life may do without asking: the one choice, who does what of three example tasks, then his instructions. */
@Composable
internal fun AutomationArea(app: App) {
    val settings = app.store.settingsModel
    val model = app.store.automation
    WhileInFront { app.store.instructions.refresh() }
    // What came of a change is said on the visit it was made on.
    val visit = rememberSaveable { Random.nextLong() }
    var asked by rememberSaveable { mutableStateOf<String?>(null) }
    SettingsFrame(app, SettingsArea.Automation.title, "What can Life do without asking?", SettingsAsk.of(SettingsArea.Automation)) { view ->
        val automation = view.automation
        val level = model.pending ?: automation?.level
        val now = view.automationParts(settings::shown)
        if (automation != null) {
            val choices = buildList {
                automation.levels.forEach { add(it.id to it.label) }
                if (level == CUSTOM) add(CUSTOM to "Custom")
            }
            ChoiceSelector(
                label = "Automation level",
                choices = choices,
                selection = level,
                isEnabled = !model.isBusy && app.thread.outOfReachSince == null,
            ) { picked ->
                val choice = automation.levels.firstOrNull { it.id == picked } ?: return@ChoiceSelector
                when {
                    model.isBusy || choice.id == level -> {}
                    choice.needsConfirm -> asked = choice.id
                    else -> model.choose(choice.id, visit, isConfirmed = false)
                }
            }
        } else {
            Said(Setting.CANT_TELL)
        }
        // A level that can't be told still leaves the parts, each with its switch.
        if (level == CUSTOM || automation == null) {
            SettingsRow("Part by part", now?.sentence) { app.pages.open(SettingDetailPage("Automation, part by part", SettingsMap.automationParts)) }
        }
        model.outcome(visit)?.let { outcome ->
            outcome.words?.let { words ->
                PlainRow(words, trailing = if (outcome.undo != null) { { RowButton("Undo", "the change") { model.undo(visit) } } } else null)
            }
            outcome.problem?.let { Said(it, isProblem = true) }
        }
        if (automation?.needsTodoApp == true) {
            view.setting(TODO_LIST)?.let { list ->
                SettingsRow("Add a to-do app", "Life can’t add to-dos without one") { app.pages.open(SettingDetailPage(list.label, listOf(list.key))) }
            }
        }
        (model.pending?.let { view.automationParts(it) } ?: now)?.let { ExampleTasks(it.examples) }
        Said("Life always asks before sending or paying.")
        OwnWordsList(
            app, "Instructions", empty = "Nothing yet. Tell Life how you like things done.", lines = { !it.isException }, add = "Add instruction",
        ) { app.pages.open(OwnWordsPage(null)) }
        AreaRows(app, view, SettingsArea.Automation)
        val choice = automation?.levels?.firstOrNull { it.id == asked } ?: return@SettingsFrame
        val moves = now?.let { from -> view.automationParts(choice.id)?.let { from.movedTo(it) { key -> view.setting(key)?.label ?: key } } }
        AreYouSure("${choice.label}?", moves?.let { "This sets $it." } ?: "This changes which actions Life takes automatically.", "Change", isDestructive = false) { isYes ->
            asked = null
            if (isYes) model.choose(choice.id, visit, isConfirmed = true)
        }
    }
}

private const val CUSTOM = "custom"
private const val TODO_LIST = "todoList"

/** Who does what of three made-up tasks: what the choice above does, never a control. */
@Composable
private fun ExampleTasks(examples: List<AutomationParts.Example>) {
    val brand = Brand.current
    Column(Modifier.inset.padding(vertical = 16.dp).fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
        BasicText("Example", style = small(brand.muted))
        Column(Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(Brand.panel)).padding(16.dp), Arrangement.spacedBy(20.dp)) {
            examples.forEach { example ->
                Column(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(8.dp)) {
                    BasicText(example.task, style = body(brand.ink))
                    ShareBar(example.share)
                    val life = @Composable { modifier: Modifier -> example.life?.let { BasicText(it, modifier, style = small(brand.muted)) } }
                    val you = @Composable { example.you?.let { BasicText(it, style = small(brand.muted)) } }
                    if (isLargeText) {
                        life(Modifier)
                        you()
                    } else {
                        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
                            life(Modifier.weight(1f))
                            you()
                        }
                    }
                }
            }
        }
    }
}

/** Life's part of a task and his, which slide as the choice changes. */
@Composable
private fun ShareBar(share: Float) {
    val brand = Brand.current
    val life by animateFloatAsState(share, label = "Life’s part")
    val bar = Modifier.height(8.dp)
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(if (share > 0f && share < 1f) 2.dp else 0.dp)) {
        if (life > 0f) Box(bar.weight(life).background(brand.ai, RoundedCornerShape(4.dp)))
        if (life < 1f) Box(bar.weight(1f - life).background(brand.ink, RoundedCornerShape(4.dp)))
    }
}
