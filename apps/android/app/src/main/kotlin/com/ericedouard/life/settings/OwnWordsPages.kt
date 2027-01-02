package com.ericedouard.life.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import android.text.format.DateFormat
import androidx.compose.ui.platform.LocalContext
import com.ericedouard.life.App
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.connector.AskedFrom
import java.time.ZoneId
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.SectionHeading
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import java.time.Instant

@Composable
internal fun hisClock() = HisClock(ZoneId.systemDefault(), DateFormat.is24HourFormat(LocalContext.current))

/** His instructions of one kind, newest first, with a way to add one. `detail` says what one did, in place of its status. */
@Composable
internal fun OwnWordsList(
    app: App, title: String, empty: String, lines: (Instruction) -> Boolean, add: String, detail: (Instruction) -> String? = { null }, onAdd: () -> Unit,
) {
    val model = app.store.instructions
    val clock = hisClock()
    val held = model.view?.genericLines?.filter(lines)?.sortedByDescending { it.at }
    var showsAll by rememberSaveable { mutableStateOf(false) }
    SettingsHeading(title)
    when {
        held == null -> NotReadYet(app)
        held.isEmpty() -> Said(empty)
        else -> {
            val isLong = held.size > SHOWN + 1 && !showsAll
            (if (isLong) held.take(SHOWN) else held).forEach { line ->
                SettingsRow("“${line.text}”", detail(line) ?: line.status(Instant.now(), clock)) { app.pages.open(OwnWordsPage(line.id)) }
            }
            if (isLong) TextButton({ showsAll = true }, Modifier.padding(horizontal = 4.dp)) { Text("Show all ${held.size}") }
        }
    }
    Pill(add, primary = false, Modifier.inset.padding(vertical = 4.dp), onClick = onAdd)
}

private const val SHOWN = 3

/** Where a new one holds, in the words Life reads it with. */
private const val EVERYTHING = "everything"

/** His instructions were never read: why, or that they are being. */
@Composable
private fun NotReadYet(app: App) {
    val model = app.store.instructions
    Said(model.problem ?: "One moment", isProblem = model.problem != null)
    if (model.problem != null) Pill("Try again", primary = false, Modifier.inset.padding(vertical = 4.dp)) { model.readAgain() }
}

/** How Life handles one matter or person (`HowLifeHandles.swift`, rows A184 & A187): reuses the exact Settings editor
 * without adding duplicate horizontal gutter inside `ScrollingColumn`. */
@Composable
internal fun HowLifeHandles(
    app: App,
    title: String,
    own: Set<String>,
    reaching: Set<String>,
    scope: String,
) {
    val brand = Brand.current
    val model = app.store.instructions
    WhileInFront { if (model.view == null) model.refresh() }
    val (ownLines, broaderLines) = model.view?.handling(own, reaching) ?: (emptyList<Instruction>() to emptyList())
    val clock = hisClock()
    val now = Instant.now()
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionHeading(title)
        if (ownLines.isEmpty() && broaderLines.isEmpty()) {
            BasicText("Follows your defaults.", style = small(brand.muted))
        }
        ownLines.forEach { line ->
            InstructionHandleRow("“${line.text}”", line.status(now, clock)) { app.pages.open(OwnWordsPage(line.id)) }
        }
        broaderLines.forEach { line ->
            InstructionHandleRow("“${line.text}”", line.name?.let { "From $it" } ?: line.status(now, clock)) {
                app.pages.open(OwnWordsPage(line.id))
            }
        }
        Pill("Add rule", primary = false) {
            app.pages.open(OwnWordsPage(id = null, defaultScope = scope))
        }
    }
}

@Composable
private fun InstructionHandleRow(words: String, detail: String?, onClick: () -> Unit) {
    val brand = Brand.current
    Column(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onClick).padding(vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        BasicText(words, style = body(brand.ink))
        if (!detail.isNullOrBlank()) BasicText(detail, style = small(brand.muted))
    }
}

/** One of his instructions, its whole current wording, to change or remove; and how Life understands it. Null `id`: a new one, on how
 * Life works (or on `defaultScope` when opened from a matter or person). */
data class OwnWordsPage(
    val id: String?,
    val defaultScope: String? = null,
) : SettingsPlace {
    /** What `InstructionsModel` knows a change made here by. */
    private val subject: String get() = id ?: "instruction.new"

    @Composable override fun Content(app: App) {
        val model = app.store.instructions
        if (id == null) return SettingsFrame(app, "Add instruction", ask = askOf(null)) { Words(app, null) }
        WhileInFront { model.refresh() }
        val line = model.view?.line(id)
        // The line as he opened it: Life's read may drop it as his change lands, before the page closes.
        var opened by remember { mutableStateOf(line) }
        if (line != null) opened = line
        SettingsFrame(app, if (opened?.isException == false) "Instruction" else "Exception", ask = askOf(opened)) {
            val shown = opened
            when {
                model.view == null -> NotReadYet(app)
                shown == null || line == null && model.busy != id -> Said("This was changed or ended since.")
                else -> key(id) { Words(app, shown) }
            }
        }
    }

    private fun askOf(line: Instruction?) = SettingsAsk.of(if (line?.isException == true) SettingsArea.Interruptions else SettingsArea.Automation)

    @Composable
    private fun Words(app: App, line: Instruction?) {
        val model = app.store.instructions
        val words = rememberSaveable(saver = TextFieldState.Saver) { TextFieldState(line?.text.orEmpty()) }
        var isEmpty by remember { mutableStateOf(false) }
        var isAsking by rememberSaveable { mutableStateOf(false) }
        // Why an earlier new one was not kept says nothing of this one.
        var isTried by rememberSaveable { mutableStateOf(line != null) }
        line?.status(Instant.now(), hisClock())?.let { Said(it, isLarge = true) }
        SettingField(words, if (line?.saidOtherwise == null) "In your words" else "Life follows this", dictationHost = app.dictationHost, dictationTarget = "own-words:$subject")
        line?.saidOtherwise?.let { Said("You said “$it”") }
        line?.understood?.let {
            SettingsHeading("How Life understands it")
            Said(it)
        }
        if (isEmpty) Said("Say what you want first.", isProblem = true)
        if (isTried) model.refusal(subject)?.let { Said(it, isProblem = true) }
        // One change at a time, another line's too: a tap now would go nowhere.
        if (model.busy != null) return Said("Saving…")
        Save {
            val said = words.text.trim().toString()
            isEmpty = said.isEmpty()
            isTried = true
            when {
                isEmpty -> {}
                line == null -> change(app, InstructionChange.Apply(InstructionRequest(defaultScope ?: EVERYTHING, said, said)))
                said == line.text -> close(app)
                else -> line.rewritten(said)?.let { change(app, InstructionChange.Apply(it)) } ?: askLife(app, line, said)
            }
        }
        if (line == null) return
        Pill("Remove", primary = false, Modifier.inset.padding(vertical = 4.dp)) { isAsking = true }
        if (!isAsking) return
        AreYouSure("Remove this?", "“${line.text}”", "Remove", isDestructive = true) { isYes ->
            isAsking = false
            if (isYes) change(app, InstructionChange.Remove(line.id, line.text))
        }
    }

    /** What it does was read from his old words, so only Life can say what the new ones do: they go as his ask. */
    private fun askLife(app: App, line: Instruction, said: String) {
        app.thread.ask("Change “${line.text}” to “$said”", AskedFrom(open = askOf(line).screen, tab = "settings")) ?: return
        app.pages.closeAll(Tab.Life)
    }

    private fun change(app: App, change: InstructionChange) = app.store.instructions.change(subject, change) { why ->
        if (why == null) close(app)
        // He left the page that would say so.
        else if (app.pages.top.page != this) app.toasts.say("Your instruction didn’t change. $why")
    }

    private fun close(app: App) {
        if (app.pages.top.page == this) app.pages.back()
    }
}

/** What he replaced or ended, newest first, each with its way back. */
@Composable
internal fun EarlierInstructions(app: App) {
    val model = app.store.instructions
    val clock = hisClock()
    var asked by rememberSaveable { mutableStateOf<String?>(null) }
    WhileInFront { model.refresh() }
    val view = model.view ?: return NotReadYet(app)
    val history = view.genericHistory
    if (history.isEmpty()) Said("No earlier instructions", isLarge = true)
    for (line in history) {
        val canRestore = line.restoration(Instant.now()) != null
        PlainRow(
            "“${line.text}”", listOfNotNull(clock.moment(line.at), line.understood, line.status(Instant.now(), clock)).joinToString("\n"),
            trailing = if (canRestore && model.busy == null) { { RowButton("Restore", line.text) { asked = line.id } } } else null,
        )
        if (model.busy == line.id) Said("Restoring…")
        model.refusal(line.id)?.let { Said(it, isProblem = true) }
    }
    val line = view.history.firstOrNull { it.id == asked } ?: return
    val request = line.restoration(Instant.now()) ?: return
    val replaced = view.line(request.replaces.orEmpty())
    val message = (replaced?.let { "This replaces “${it.text}”." } ?: "Life will follow this again.") +
        if (request.until == null) " It will have no end date." else ""
    AreYouSure("Restore this?", message, "Restore", isDestructive = replaced != null) { isYes ->
        asked = null
        if (isYes) model.change(line.id, InstructionChange.Apply(request))
    }
}

/** His defaults on everything that live in `area`, each a row. */
@Composable
internal fun InstructionDefaultRows(app: App, area: SettingsArea) {
    val model = app.store.instructions
    WhileInFront { model.refresh() }
    model.view?.defaults.orEmpty().filter { SettingsMap.home(it.key, it.section) == SettingsMap.Home.More(area) }
        .forEach { row -> SettingsRow(row.label, row.now) { app.pages.open(InstructionDefaultPage(row.family)) } }
}

/** One of them: its choices, and what they do. */
data class InstructionDefaultPage(val family: String) : SettingsPlace {
    @Composable override fun Content(app: App) {
        val model = app.store.instructions
        WhileInFront { model.refresh() }
        val row = model.view?.defaults?.firstOrNull { it.family == family }
        SettingsFrame(app, row?.label.orEmpty(), ask = SettingsAsk.of(SettingsArea.Interruptions)) {
            if (row == null) return@SettingsFrame if (model.view == null) NotReadYet(app) else Said("Your computer doesn’t have this setting.")
            var picked by remember { mutableStateOf(row.effect) }
            val shown = if (model.busy == row.key) picked else row.effect
            row.caption?.let { Said(it) }
            Column(Modifier.selectableGroup()) {
                row.choices.forEach { choice ->
                    ChoiceRow(choice.label, choice.effect == shown) {
                        val request = row.pick(choice)
                        if (request != null && choice.effect != shown && model.busy == null) {
                            picked = choice.effect
                            model.change(row.key, InstructionChange.Apply(request))
                        }
                    }
                }
            }
            if (model.busy != null) Said("Saving…")
            model.refusal(row.key)?.let { Said(it, isProblem = true) }
            About(row.info)
        }
    }
}
