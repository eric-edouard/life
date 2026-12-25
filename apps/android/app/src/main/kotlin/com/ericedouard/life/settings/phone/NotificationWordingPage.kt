package com.ericedouard.life.settings.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Save
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingField
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.TryAgain
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.parts
import com.ericedouard.life.settings.text
import com.ericedouard.life.settings.with

/** One kind of notification he can reword: its name and its usual words, with made-up content where Life fills it in.
 * `hasText`: Life takes a text for it, not only a title. */
data class WordingKind(val id: String, val name: String, val usualTitle: String?, val usualText: String?, val hasText: Boolean) {
    /** His own words for one part of it, as he wrote them. */
    fun own(part: String, value: JsonElement): String = value.parts[id]?.parts?.get(part)?.text.orEmpty()

    /** Title and text as the notification shows them. */
    fun shown(title: String, text: String): List<String> =
        listOfNotNull(wording(title, usualTitle), if (hasText) wording(text, usualText) else null)

    /** What Life keeps for it; null: the usual words. */
    fun kept(title: String, text: String): JsonObject? =
        listOf("title" to title.trim(), "body" to if (hasText) text.trim() else "").filter { it.second.isNotEmpty() }
            .associate { (part, words) -> part to JsonPrimitive(words) }.ifEmpty { null }?.let(::JsonObject)

    companion object {
        const val LONGEST = 240

        private val usual = listOf(
            WordingKind("answer", "Answer ready", "Life", "Your train leaves at 14:10", true),
            WordingKind("calendar", "Appointment", "Soon", "Dentist at 15:00", true),
            WordingKind("exactAlert", "Reminder at a set time", "Reminder", "Take the bread out", true),
            WordingKind("failure", "Something failed", "Life", "That didn’t work. Open Life to try again", true),
            WordingKind("heard", "“Hey Life” heard you", "Life", "Working on it", true),
            WordingKind("requestPreviewUnavailable", "Request without a preview", "Life", "Something needs your answer", true),
            WordingKind("voiceWaiting", "Recordings waiting", "Pendant", "Open Life to upload your recordings", true),
            WordingKind("draftReady", "Draft ready", "A reply is ready", null, false),
        )

        /** The kinds Life takes, in its order; one this app doesn't know keeps Life's name for it. */
        fun all(setting: Setting): List<WordingKind> = setting.control.editor?.fields.orEmpty().map { field ->
            val hasText = field.editor.fields.any { it.key == "body" }
            usual.firstOrNull { it.id == field.key }?.copy(hasText = hasText) ?: WordingKind(field.key, field.label, null, null, hasText)
        }

        /** `own` as it is shown: the usual words where he wrote none, or where he asked for them. */
        fun wording(own: String, usual: String?): String? = own.trim().ifEmpty { return usual }.replace("{original}", usual.orEmpty())
    }
}

/** How each kind of notification reads. */
data object NotificationWordingPage : SettingsPlace {
    @Composable override fun Content(app: App) = WordingFrame(app, "Notification wording", "How should notifications read?") { _, setting, shown ->
        Said("Your phone uses your wording for notifications once Life sends them.")
        for (kind in remember(setting) { WordingKind.all(setting) }) {
            val words = kind.shown(kind.own("title", shown), kind.own("body", shown))
            SettingsRow(kind.name, words.joinToString(": ").ifEmpty { null }) { app.pages.open(WordingKindPage(kind.id)) }
        }
        model(app).refusal(setting.key)?.let { Said(it, isProblem = true) }
        Said("Default: Usual wording")
    }
}

/** One kind's words: how it reads with them, then the words. */
data class WordingKindPage(val id: String) : SettingsPlace {
    @Composable override fun Content(app: App) {
        val name = model(app).view?.setting(SettingsMap.NOTIFICATION_WORDING)?.let(WordingKind::all)?.firstOrNull { it.id == id }?.name
        WordingFrame(app, name.orEmpty(), null) { page, setting, shown -> Words(app, page, setting, shown) }
    }

    @Composable
    private fun Words(app: App, page: SettingsPlace, setting: Setting, shown: JsonElement) {
        val kind = remember(setting) { WordingKind.all(setting) }.firstOrNull { it.id == id } ?: return Said("Your computer doesn’t have this setting.")
        val ownTitle = kind.own("title", shown)
        val ownText = kind.own("body", shown)
        val title = rememberSaveable(saver = TextFieldState.Saver) { TextFieldState(ownTitle) }
        val text = rememberSaveable(saver = TextFieldState.Saver) { TextFieldState(ownText) }
        var isTooLong by remember { mutableStateOf(false) }
        val isDirty = title.text.toString() != ownTitle || text.text.toString() != ownText
        LaunchedEffect(isDirty) { app.hasUnsavedWordingEdit = isDirty }
        DisposableEffect(Unit) { onDispose { app.hasUnsavedWordingEdit = false } }

        fun save(title: String, text: String) {
            isTooLong = maxOf(title.trim().length, text.trim().length) > WordingKind.LONGEST
            if (isTooLong) return
            fun close() {
                app.hasUnsavedWordingEdit = false
                if (app.pages.top.page == page) app.pages.back()
            }
            val kept = kind.kept(title, text)
            if (kept == shown.parts[id]) return close()
            // Life keeps every kind's words as one value: only this kind's change here. The button he tapped said which.
            model(app).changePart(setting, isConfirmed = true, kept = ::close) { it.with(id, kept) }
        }
        kind.shown(title.text.toString(), text.text.toString()).takeIf { it.isNotEmpty() }?.let { Banner(it) }
        var activeField by rememberSaveable(id, kind.hasText) { mutableStateOf(if (kind.hasText) "body" else "title") }
        SettingField(
            title,
            "Title",
            isOneLine = true,
            dictationHost = app.dictationHost,
            dictationTarget = "wording:$id:title",
            isDictationActive = activeField == "title",
            onFocused = { activeField = "title" },
        )
        if (kind.hasText) {
            SettingField(
                text,
                "Text",
                dictationHost = app.dictationHost,
                dictationTarget = "wording:$id:body",
                isDictationActive = activeField == "body",
                onFocused = { activeField = "body" },
            )
        }
        Said("Write {original} where the usual text should go. Empty means the usual text.")
        if (isTooLong) Said("${WordingKind.LONGEST} letters is the most.", isProblem = true)
        model(app).refusal(setting.key)?.let { Said(it, isProblem = true) }
        Save { save(title.text.toString(), text.text.toString()) }
        if ((ownTitle + ownText).isNotEmpty()) Pill("Use usual text", primary = false, Modifier.inset.padding(vertical = 4.dp)) { save("", "") }
    }
}

private fun model(app: App) = app.store.settingsModel

@Composable
private fun SettingsPlace.WordingFrame(
    app: App, title: String, question: String?, content: @Composable (SettingsPlace, Setting, JsonElement) -> Unit,
) = SettingsFrame(app, title, question, SettingsAsk.of(SettingsArea.Interruptions)) { view ->
    val setting = view.setting(SettingsMap.NOTIFICATION_WORDING)
    val shown = setting?.let(model(app)::shown)?.takeIf(setting::isKnown)
    if (setting == null || shown == null) {
        Said(Setting.CANT_TELL)
        TryAgain(app, "Check again")
    } else {
        content(this@WordingFrame, setting, shown)
    }
}

/** A notification as his lock screen shows it: its title, then its text. */
@Composable
private fun Banner(words: List<String>) {
    val brand = Brand.current
    Column(
        Modifier.inset.padding(vertical = 8.dp).fillMaxWidth().background(brand.tint, RoundedCornerShape(Brand.block)).padding(16.dp)
            .semantics(mergeDescendants = true) {},
        Arrangement.spacedBy(2.dp),
    ) {
        words.forEachIndexed { index, line -> BasicText(line, style = if (index == 0) heading(brand.ink) else small(brand.muted)) }
    }
}
