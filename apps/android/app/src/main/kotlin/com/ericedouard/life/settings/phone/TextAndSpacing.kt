package com.ericedouard.life.settings.phone

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.thread.ExampleTurn
import com.ericedouard.life.ui.Design
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.AskForChange
import com.ericedouard.life.settings.ChoiceRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.StepperRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.privacy.listed

internal const val TEXT_AND_SPACING = "Text size and spacing"

/** Some of the thread's text and spacing changed together, on one page: each basic by its name, with its label there. */
data class TextPart(val title: String, val basics: List<Pair<String, String>>) {
    fun isChanged(design: Design) = basics.any { (name) -> design.value(name) != Design.definitions.getValue(name).default }

    /** Its line among the parts. */
    fun line(design: Design): String {
        val size = basics.firstOrNull { (name) -> name.endsWith(".size") }?.let { (name) -> "${design.value(name)} pt" }
        val words = if (isChanged(design)) listOfNotNull(size, "changed") else listOf(size ?: "standard")
        val isDrawn = basics.any { (name) -> isDrawn(name) }
        return words.joinToString(", ").replaceFirstChar(Char::uppercase) + if (isDrawn) "" else ". Not shown on Android yet"
    }

    companion object {
        /** Every basic Life has, once each; one with no name here keeps its description, so none is lost. */
        val all: List<TextPart> by lazy {
            val styles = listOf(
                "greeting" to "Greeting", "answer.heading2" to "Large heading", "answer.heading3" to "Small heading",
                "answer.body" to "Answers", "answer.strong" to "Bold text", "thread.secondary" to "Secondary text",
                "thread.caption" to "Captions", "owner.message" to "Your messages", "answer.code" to "Code",
            ).map { (prefix, title) ->
                TextPart(title, listOf("$prefix.size" to "Size", "$prefix.weight" to "Weight", "$prefix.lineSpacing" to "Line spacing"))
            }
            val named = styles + TextPart(
                "Spacing",
                listOf(
                    "thread.speakerGap" to "Between speakers", "thread.turnGap" to "Between turns", "thread.gutter" to "Screen edges",
                    "thread.itemGap" to "Between parts", "answer.paragraphGap" to "Between paragraphs",
                    "answer.headingBefore" to "Above a heading", "answer.headingAfter" to "Below a heading",
                    "answer.listItemGap" to "Between list items", "answer.listMarkerGap" to "After a list mark",
                ),
            ) + TextPart(
                "Message bubble",
                listOf(
                    "owner.horizontalPadding" to "Inside, left and right", "owner.verticalPadding" to "Inside, top and bottom",
                    "owner.inset" to "Outside", "owner.statusGap" to "Above the status", "owner.alignment" to "Position",
                    "owner.background" to "Color",
                ),
            )
            val listed = named.flatMap { it.basics }.map { it.first }.toSet()
            val rest = Design.definitions.filterKeys { it !in listed }.map { (name, basic) -> name to basic.description }
            (named.map { part -> part.copy(basics = part.basics.filter { it.first in Design.definitions }) } + TextPart("Other", rest))
                .filter { it.basics.isNotEmpty() }
        }

        fun isDrawn(name: String) = DesignBasic.entries.any { it.key == name }

        /** The line of the whole page, in More. */
        fun summary(design: Design): String = when (val changed = Design.definitions.count { (name, basic) -> design.value(name) != basic.default }) {
            0 -> "Standard"
            1 -> "1 change"
            else -> "$changed changes"
        }
    }
}

/** How big and how far apart the thread's words are, each part on its own page, under a sample drawn with them. */
@Composable
internal fun TextAndSpacingContent(app: App) {
    val design = app.look.shown(app.design)
    var isAsking by rememberSaveable { mutableStateOf(false) }
    LookFrame(app, TEXT_AND_SPACING, design) {
        TextPart.all.forEach { part -> SettingsRow(part.title, part.line(design)) { app.pages.open(TextPartPage(part.title)) } }
        Pill("Undo last change", primary = false, Modifier.inset.padding(top = 12.dp), onClick = app.look::undo)
        if (TextPart.all.any { it.isChanged(design) }) {
            Pill("Use standard", primary = false, Modifier.inset.padding(vertical = 4.dp)) { isAsking = true }
        }
    }
    if (isAsking) {
        AreYouSure("Reset text and spacing?", "Puts every text and spacing setting back to its default.", "Use standard", isDestructive = true) {
            isAsking = false
            if (it) app.look.resetAll()
        }
    }
}

/** One part's numbers and choices, each kept as he changes it. */
data class TextPartPage(val title: String) : SettingsPlace {
    @Composable override fun Content(app: App) {
        val design = app.look.shown(app.design)
        val part = TextPart.all.firstOrNull { it.title == title }
        LookFrame(app, title, design) {
            part?.basics?.forEach { (name, label) -> Basic(app, design, name, label) }
            if (part?.isChanged(design) == true) {
                Pill("Use standard", primary = false, Modifier.inset.padding(top = 12.dp)) {
                    for ((name) in part.basics) {
                        val standard = Design.definitions.getValue(name).default
                        if (design.value(name) != standard) app.look.set(name, standard)
                    }
                }
            }
        }
    }
}

@Composable
private fun LookFrame(app: App, title: String, design: Design, rows: @Composable () -> Unit) {
    WhileInFront { app.readLook() }
    PageFrame(app, title, field = { AskForChange(app, SettingsAsk.of(SettingsArea.Phone)) }) { padding ->
        SettingsColumn(padding) {
            CompositionLocalProvider(LocalDesign provides design) {
                Box(
                    Modifier.inset.padding(vertical = 12.dp).clearAndSetSemantics {
                        contentDescription = "Example. You: When is my train? Life: At 14:10, from platform 4. Leave home by 13:30."
                    },
                ) { ExampleTurn("When is my train?", "At 14:10, from platform 4. Leave home by 13:30.") }
            }
            app.look.problem?.let { Said(it, isProblem = true) }
            rows()
        }
    }
}

@Composable
private fun Basic(app: App, design: Design, name: String, label: String) {
    val basic = Design.definitions.getValue(name)
    val now = design.value(name)
    val note = if (TextPart.isDrawn(name)) null else "Not shown on Android yet"
    val choices = basic.choices
    if (choices != null) {
        SettingsHeading(label)
        note?.let { Said(it) }
        // Colours he gave in words to Life are none of the choices, and stay until he picks one.
        if (now !in choices) Said("Now: your own colors")
        Column(Modifier.selectableGroup()) {
            choices.forEach { ChoiceRow(it.replaceFirstChar(Char::uppercase), it == now) { app.look.set(name, it) } }
        }
    } else {
        val number = now.toFloatOrNull()?.toInt() ?: return
        val step = if (name.endsWith(".weight")) 50 else 1
        val range = (basic.min ?: 0f).toInt()..(basic.max ?: 999f).toInt()
        StepperRow("$label: $number", note, label, { number + it * step in range }) { app.look.set(name, "${number + it * step}") }
    }
}
