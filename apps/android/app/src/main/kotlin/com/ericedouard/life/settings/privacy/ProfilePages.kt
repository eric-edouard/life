package com.ericedouard.life.settings.privacy

import com.ericedouard.life.settings.Profile
import com.ericedouard.life.settings.ProfileChange
import com.ericedouard.life.settings.ProfileChanges

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.ui.Pill
import java.util.Locale
import kotlinx.serialization.json.JsonObject
import com.ericedouard.life.settings.About
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.PrivacyPage
import com.ericedouard.life.settings.RowButton
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Save
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingField
import com.ericedouard.life.settings.SettingGroups
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.TryAgain
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.text

/** One part of his profile, on a page of its own. */
enum class ProfilePart(val title: String) {
    Called("What Life calls you"), About("Who you are"), Goals("Goals"), MayKeep("What Life may keep"), Languages("Languages");

    /** Its value on About you's row. */
    fun summary(profile: Profile): String = when (this) {
        Called -> profile.called
        About -> profile.about
        MayKeep -> profile.mayKeep
        Goals -> profile.goals.size.takeIf { it > 0 }?.let { if (it == 1) "1 goal" else "$it goals" }
        Languages -> profile.languages.joinToString(transform = ::languageName).ifEmpty { null }
    } ?: Setting.NOT_SET
}

/** "French" for `fr`; the code itself when this phone has no name for it. */
internal fun languageName(code: String): String =
    Locale.forLanguageTag(code).getDisplayName(Locale.ENGLISH).ifEmpty { code }

/** Who he told Life he is, then what Life writes about him and his people. */
@Composable
internal fun AboutYouRows(app: App, view: SettingsView) {
    SettingsHeading("Profile")
    val profile = view.profile
    if (profile == null) {
        Said(NO_PROFILE)
        TryAgain(app, "Check again")
    } else {
        ProfilePart.entries.forEach { SettingsRow(it.title, it.summary(profile)) { app.pages.open(ProfilePage(it)) } }
    }
    SettingGroups(app, view, SettingsMap.groups(PrivacyPage.AboutYou, view, com.ericedouard.life.pendant.pendantPlace(app)))
}

private const val NO_PROFILE = "Life can’t say what it knows about you now."

data class ProfilePage(val part: ProfilePart) : SettingsPlace {
    @Composable override fun Content(app: App) = SettingsFrame(app, part.title, ask = SettingsAsk.of(SettingsArea.Privacy)) { view ->
        val changes = app.store.profileChanges
        LaunchedEffect(Unit) { changes.forget() }
        // An editor starts from what is stored: opened on nothing, its Save would replace it.
        val profile = view.profile
        if (profile == null) {
            Said(NO_PROFILE)
            TryAgain(app, "Check again")
            return@SettingsFrame
        }
        fun close() {
            if (app.pages.top.page == this@ProfilePage) app.pages.back()
        }
        when (part) {
            ProfilePart.Called -> Words(app, changes, profile, "Your name", profile.called, isOneLine = true, "profile:called", ProfileChange::called, ::close)
            ProfilePart.About -> Words(app, changes, profile, "A short note about you", profile.about, isOneLine = false, "profile:about", ProfileChange::about, ::close)
            ProfilePart.MayKeep ->
                Words(app, changes, profile, "What Life may and may not keep", profile.mayKeep, isOneLine = false, "profile:may-keep", ProfileChange::mayKeep, ::close)
            ProfilePart.Goals -> Goals(app, view, profile)
            ProfilePart.Languages -> Languages(changes, profile, ::close)
        }
        changes.refusal?.let { Said(it, isProblem = true) }
    }
}

/** His words for one part, replacing what is stored on Save. */
@Composable
private fun Words(
    app: App, changes: ProfileChanges, profile: Profile, label: String, held: String?, isOneLine: Boolean,
    dictationTarget: String, change: (String) -> JsonObject, close: () -> Unit,
) {
    val stored = held.orEmpty()
    val field = rememberSaveable(saver = TextFieldState.Saver) { TextFieldState(stored) }
    var startedFrom by rememberSaveable { mutableStateOf(stored) }
    // Words he hasn't touched follow what Life holds; his own stay, with what Life holds now over them.
    LaunchedEffect(stored) {
        if (field.text.toString() == startedFrom) {
            field.setTextAndPlaceCursorAtEnd(stored)
            startedFrom = stored
        }
    }
    if (stored != startedFrom) Said(if (stored.isEmpty()) "Life holds nothing here now." else "Life holds now: “$stored”")
    SettingField(field, label, isOneLine = isOneLine, dictationHost = app.dictationHost, dictationTarget = dictationTarget)
    val words = field.text.trim().toString()
    if (words.isNotEmpty() && !changes.isBusy) Save { if (words == stored) close() else changes.send(profile, change(words), close) }
}

/** His goals, first his first: a tap opens one to reword or remove it, the arrows move it. */
@Composable
private fun Goals(app: App, view: SettingsView, profile: Profile) {
    val changes = app.store.profileChanges
    // Known by its words: its number is another goal's once they move.
    var editing by rememberSaveable { mutableStateOf<String?>(null) }
    var activeField by rememberSaveable { mutableStateOf("add") }
    LaunchedEffect(editing) { activeField = if (editing != null) "edit:$editing" else "add" }
    if (profile.goals.isEmpty()) Said("No goals yet.")
    for (goal in profile.goals) {
        key(goal) {
            val isOpen = editing == goal.text
            PlainRow(
                goal.text, modifier = Modifier.clickable(role = Role.Button, onClickLabel = if (isOpen) "Close" else "Change it") { editing = goal.text.takeIf { !isOpen } },
                trailing = {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for ((by, spoken) in listOf(-1 to "Move up", 1 to "Move down")) {
                            val move = ProfileChange.moveGoal(profile.goals, goal, by)
                            FilledTonalIconButton({ move?.let { changes.send(profile, it) } }, enabled = move != null && !changes.isBusy) {
                                Icon(painterResource(R.drawable.ic_arrow_down), "$spoken, ${goal.text}", Modifier.rotate(if (by < 0) 180f else 0f))
                            }
                        }
                    }
                },
            )
            if (isOpen) {
                OpenGoal(
                    app, view, profile, goal,
                    isDictationActive = activeField == "edit:${goal.text}",
                    onFocused = { activeField = "edit:${goal.text}" },
                ) { editing = null }
            }
        }
    }
    val added = rememberTextFieldState()
    SettingField(
        added,
        "Add a goal",
        isOneLine = true,
        dictationHost = app.dictationHost,
        dictationTarget = "profile:goal:add",
        isDictationActive = activeField == "add",
        onFocused = { activeField = "add" },
    )
    val words = added.text.trim().toString()
    if (words.isNotEmpty() && !changes.isBusy) {
        Pill("Add", primary = true, Modifier.inset.padding(vertical = 4.dp)) {
            // The words stay in the field until Life keeps them.
            changes.send(profile, ProfileChange.addGoal(words)) { if (added.text.trim().toString() == words) added.clearText() }
        }
    }
}

@Composable
private fun OpenGoal(
    app: App, view: SettingsView, profile: Profile, goal: Profile.Goal,
    isDictationActive: Boolean, onFocused: () -> Unit, close: () -> Unit,
) {
    val changes = app.store.profileChanges
    val field = rememberTextFieldState(goal.text)
    SettingField(
        field,
        "Goal",
        isOneLine = true,
        dictationHost = app.dictationHost,
        dictationTarget = "profile:goal:${goal.text}",
        isDictationActive = isDictationActive,
        onFocused = onFocused,
    )
    val words = field.text.trim().toString()
    if (words.isNotEmpty() && words != goal.text && !changes.isBusy) Save { changes.send(profile, ProfileChange.editGoal(goal, words), close) }
    if (changes.isBusy) return
    Pill("Remove", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
        app.store.settingsModel.ask(view, "Remove this goal?", "Life stops steering toward this goal.", "Remove", isDestructive = true) {
            changes.send(profile, ProfileChange.removeGoal(goal), close)
        }
    }
}

/** The languages he reads, in order, written together on Save. */
@Composable
private fun Languages(changes: ProfileChanges, profile: Profile, close: () -> Unit) {
    // Null until he changes one: what Life holds shows until then, and again once that changed, so his Save never undoes it unseen.
    var picked by rememberSaveable(profile.languages) { mutableStateOf<ArrayList<String>?>(null) }
    val codes = picked ?: profile.languages
    Said("The languages you read. Life translates any other for you.")
    for (code in codes) {
        val name = languageName(code)
        PlainRow(name, code, trailing = { RowButton("Remove", name) { picked = ArrayList(codes - code) } })
    }
    val added = rememberTextFieldState()
    SettingField(added, "Language code, like en or fr", isOneLine = true)
    val code = added.text.trim().toString()
    if (code.isNotEmpty()) {
        Pill("Add", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
            if (code !in codes) picked = ArrayList(codes + code)
            added.clearText()
        }
    }
    if (codes.isEmpty()) Said("Keep at least one language.")
    else if (codes != profile.languages && !changes.isBusy) Save { changes.send(profile, ProfileChange.languages(codes), close) }
}
