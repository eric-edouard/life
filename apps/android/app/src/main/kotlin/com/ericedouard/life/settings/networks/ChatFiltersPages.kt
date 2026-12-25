package com.ericedouard.life.settings.networks

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.ui.Pill
import kotlinx.coroutines.delay
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.RowButton
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Save
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingField
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.text

/** The row that opens them from the phone's settings. */
@Composable
internal fun ChatFiltersRow(app: App) {
    val model = app.store.chatFilters
    WhileInFront { model.refresh() }
    SettingsRow(app, SettingsPath.ChatFilters, "Chat filters", model.summary)
}

/** The chats he keeps out of his list, one filter each, in his words. */
@Composable
internal fun ChatFiltersContent(app: App) {
    val model = app.store.chatFilters
    WhileInFront { model.refresh() }
    SettingsFrame(app, "Chat filters", "Which chats stay out of your list?") {
        val filters = model.filters ?: return@SettingsFrame NotReadYet(model, null)
        if (filters.isEmpty()) Said("None yet. Every chat is in your list.", isLarge = true)
        filters.forEach { filter -> SettingsRow(filter.words, filter.detail(model.isOn(filter))) { app.pages.open(ChatFilterPage(filter.id)) } }
        Pill(ADD, primary = false, Modifier.inset.padding(vertical = 4.dp)) { app.pages.open(ChatFilterPage(null)) }
        Said("These chats move to Archived in Life only.")
    }
}

private const val ADD = "Add a filter"

/** Why they can't be told, or that they are being read. */
@Composable
private fun NotReadYet(model: ChatFiltersModel, id: String?) {
    Said(model.problem ?: "One moment", isProblem = model.problem != null)
    if (model.problem != null) Pill("Try again", primary = false, Modifier.inset.padding(vertical = 4.dp)) { model.readAgain(id) }
}

/** One filter: its words, whether it is on, the chats it keeps out now with why, and Remove. Null `id`: a new one. */
data class ChatFilterPage(val id: String?) : SettingsPlace {
    @Composable override fun Content(app: App) {
        val model = app.store.chatFilters
        if (id == null) return SettingsFrame(app, ADD) { Words(app, null) }
        WhileInFront {
            model.refresh(id)
            // Life checks his chats against new words one after the other.
            while (true) {
                delay(10_000)
                if ((model.filter(id)?.toRead ?: 0) > 0 || model.problem != null) model.refresh(id)
            }
        }
        SettingsFrame(app, "Chat filter") {
            val filter = model.filter(id)
            when {
                model.filters == null -> NotReadYet(model, id)
                filter == null -> Said("This filter was removed.", isLarge = true)
                else -> {
                    Words(app, filter)
                    val isOn = model.isOn(filter)
                    if (isOn == null) PlainRow(USE, Setting.CANT_TELL)
                    else SwitchRow(USE, isOn = isOn) { model.change(ChatFilterChange.Turn(filter.id, it)) }
                    Caught(app, filter, isOn)
                    Remove(app, filter)
                }
            }
        }
    }

    @Composable
    private fun Words(app: App, filter: ChatFilter?) {
        val model = app.store.chatFilters
        // Filled once: a read landing while he types never replaces his words.
        val words = rememberSaveable(saver = TextFieldState.Saver) { TextFieldState(filter?.words.orEmpty()) }
        // Why an earlier new one was not kept says nothing of this one.
        var isTried by rememberSaveable { mutableStateOf(filter != null) }
        val subject = filter?.id ?: ChatFilterChange.NEW
        val typed = words.text.trim().toString()
        SettingField(words, "What to keep out of your list", dictationHost = app.dictationHost, dictationTarget = "chat-filter:$subject")
        if (filter == null) Said("Say it your way, like “Football groups” or “Delivery updates”.")
        if (isTried) model.refusal(subject)?.let { Said(it, isProblem = true) }
        val running = model.running(subject)
        // The switch shows its own.
        if (running != null) return if (running is ChatFilterChange.Turn) Unit else Said("Saving…")
        if (typed.isEmpty() || typed == filter?.words) return
        Save {
            isTried = true
            if (filter == null) change(app, ChatFilterChange.Add(typed), closes = true)
            else change(app, ChatFilterChange.Reword(filter.id, typed), closes = false)
        }
    }

    @Composable
    private fun Remove(app: App, filter: ChatFilter) {
        var isAsking by rememberSaveable { mutableStateOf(false) }
        if (app.store.chatFilters.running(filter.id) != null) return
        Pill("Remove filter", primary = false, Modifier.inset.padding(vertical = 12.dp)) { isAsking = true }
        if (!isAsking) return
        AreYouSure("Remove this filter?", "The chats it keeps out come back to your list.", "Remove", isDestructive = true) { isYes ->
            isAsking = false
            if (isYes) change(app, ChatFilterChange.Remove(filter.id), closes = true)
        }
    }

    private fun change(app: App, change: ChatFilterChange, closes: Boolean) = app.store.chatFilters.change(change) { why ->
        val isHere = app.pages.top.page == this
        if (why == null && closes && isHere) app.pages.back()
        // He left the page that would say so.
        if (why != null && !isHere) app.toasts.say("Your chat filter didn’t change. $why")
    }

    /** The chats it keeps out, newest first, each with why and the way back to his list. */
    @Composable
    private fun Caught(app: App, filter: ChatFilter, isOn: Boolean?) {
        val model = app.store.chatFilters
        if (isOn == null) return
        if (!isOn) return Said("Off. It keeps nothing out of your list.")
        SettingsHeading("Caught by this filter")
        val held = model.caughtBy(filter.id) ?: return NotReadYet(model, filter.id)
        if (held.chats.isEmpty()) Said(if (filter.toRead > 0) "Nothing yet." else "No chats match right now.")
        for (chat in held.chats) {
            val isBusy = model.running(chat.ref) != null
            Column {
                PlainRow(chat.name, chat.caught.firstOrNull { it.filter == filter.id }?.why, trailing = if (isBusy) null else {
                    { RowButton("Keep in my list", chat.name) { change(app, ChatFilterChange.Keep(chat.ref, filter.id), closes = false) } }
                })
                if (isBusy) Said("Saving…")
                model.refusal(chat.ref)?.let { Said(it, isProblem = true) }
            }
        }
        if (held.earlier != null) Pill("Show more", primary = false, Modifier.inset.padding(vertical = 4.dp)) { model.showMore(filter.id) }
        if (held.chats.isNotEmpty()) Said("Chats you keep stay in your list, whatever your filters say. The others wait in Archived.")
        if (filter.toRead > 0) Said("Still checking ${ChatFilter.chats(filter.toRead)}.")
    }

    private companion object {
        const val USE = "Use this filter"
    }
}
