package com.ericedouard.life.settings

import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.ericedouard.life.App

/** Whether this app draws the page: until it does, no row and no search leads there. */
val SettingsPath.isBuilt: Boolean
    get() = when (this) {
        is SettingsPath.Phone -> page == PhonePage.Pair || page == PhonePage.Connection
        is SettingsPath.Privacy -> page != PrivacyPage.ConnectedApps
        is SettingsPath.ReconnectNetwork, SettingsPath.Agents, SettingsPath.ChatFilters, SettingsPath.ComputerSetup,
        SettingsPath.History, SettingsPath.MessagingNetworks, SettingsPath.OwnerVoice, SettingsPath.TextAndSpacing,
        SettingsPath.Updates, SettingsPath.Vault, SettingsPath.VoiceRecognition -> false
        else -> true
    }

@Composable
internal fun SettingsPathContent(app: App, path: SettingsPath) = when (path) {
    is SettingsPath.Area -> SettingsFrame(app, path.area.title, ask = SettingsAsk.of(path.area)) { AreaRows(app, it, path.area) }
    is SettingsPath.More -> SettingsFrame(app, "More", path.area.title, SettingsAsk.of(path.area)) { MoreRows(app, it, path.area) }
    is SettingsPath.Defaults -> SettingsFrame(app, "Defaults", path.area.title, SettingsAsk.of(path.area)) { view ->
        val changed = SettingsMap.changed(path.area, view)
        if (changed.isEmpty()) Said(view.unreadLine ?: "Everything here is as Life came.")
        changed.forEach { SettingEditorOf(app, view, it, isNamed = true) }
    }
    is SettingsPath.Ai -> SettingsFrame(app, path.page.title, ask = SettingsAsk.of(SettingsArea.AiUsage)) { Editors(app, it, SettingsMap.keysOn(path.page)) }
    is SettingsPath.Privacy -> SettingsFrame(app, path.page.title, ask = SettingsAsk.of(SettingsArea.Privacy)) {
        Editors(app, it, SettingsMap.keysOn(path.page))
        SettingGroups(app, it, SettingsMap.groups(path.page, it))
    }
    is SettingsPath.Section -> {
        val title = app.store.settingsModel.view?.sections?.firstOrNull { it.id == path.id }?.title.orEmpty()
        SettingsFrame(app, title) { view -> view.listed.filter { it.section == path.id }.forEach { SettingLine(app, view, it) } }
    }
    SettingsPath.SpeechToText -> SettingsFrame(app, "Speech to text", "Where are recordings transcribed?", SettingsAsk.of(SettingsArea.Pendant)) {
        Editors(app, it, listOf(SettingsMap.TRANSCRIBER) + SettingsMap.speechToText)
    }
    SettingsPath.ComputerSleep -> SettingsFrame(app, "Computer sleep", ask = SettingsAsk.of(SettingsArea.Computer)) {
        Editors(app, it, SettingsMap.sleep)
    }
    SettingsPath.All -> SettingsFrame(app, "All settings", "A to Z") { AllRows(app, it) }
    SettingsPath.Developer -> SettingsFrame(app, "Developer", "For building and testing Life") { DeveloperRows(app, it) }
    else -> SettingsFrame(app, "Settings") { Said("This page isn’t on Android yet.", isLarge = true) }
}

private val AiPage.title
    get() = when (this) {
        AiPage.Memory -> "Memory AI"
        AiPage.Agents -> "Agent AI"
        AiPage.SpendingLimit -> "Spending limit"
        AiPage.Limits -> "Limits"
        AiPage.Models -> "Models by account"
    }

private val PrivacyPage.title
    get() = when (this) {
        PrivacyPage.Sources -> "Data sources"
        PrivacyPage.AboutYou -> "About you"
        PrivacyPage.ConnectedApps -> "Connected apps"
        PrivacyPage.Receipts -> "Read receipts and typing"
        PrivacyPage.Diagnostics -> "Usage and diagnostics"
    }

/** Settings changed right on the page, each under its name when there are several. */
@Composable
private fun Editors(app: App, view: SettingsView, keys: List<String>) {
    val settings = keys.mapNotNull(view::setting).filter { it in view.listed }
    settings.forEach { SettingEditorOf(app, view, it, isNamed = settings.size > 1) }
    if (settings.isEmpty()) Said("Your computer doesn’t have these settings.")
}

@Composable
private fun AreaRows(app: App, view: SettingsView, area: SettingsArea) {
    val model = app.store.settingsModel
    val listed = view.listed.filter { SettingsMap.home(it.key, it.section) == SettingsMap.Home.Page(area) }

    @Composable
    fun page(path: SettingsPath, title: String, vararg keys: String) {
        val on = listed.filter { it.key in keys }
        if (on.isNotEmpty()) SettingsRow(app, path, title, lineOf(on.associateWith(model::shown)))
    }

    @Composable
    fun lines(vararg inPlace: String, except: List<String> = emptyList()) {
        inPlace.forEach { key -> listed.firstOrNull { it.key == key }?.let { SettingEditorOf(app, view, it, isNamed = it.label != area.title) } }
        listed.filter { it.key !in inPlace && it.key !in except }.forEach { SettingLine(app, view, it) }
    }
    when (area) {
        SettingsArea.Pendant -> {
            lines("phone.pendantLight", except = SettingsMap.speechToText + SettingsMap.TRANSCRIBER)
            page(SettingsPath.SpeechToText, "Speech to text", SettingsMap.TRANSCRIBER)
        }
        SettingsArea.Phone -> lines("phone.appearance")
        SettingsArea.Computer -> {
            page(SettingsPath.ComputerSleep, "Computer sleep", *SettingsMap.sleep.toTypedArray())
            SettingsRow("Pairing", "What this phone is paired with") { app.pages.open(PairPage) }
            lines(except = SettingsMap.sleep)
        }
        SettingsArea.Interruptions -> lines(SettingsMap.INTERRUPTION_LEVEL)
        SettingsArea.Automation -> Said("Now: ${view.automation?.title ?: Setting.UNKNOWN}", isLarge = true)
        SettingsArea.Privacy -> PrivacyPage.entries.forEach {
            if (SettingsPath.Privacy(it).isBuilt) SettingsRow(app, SettingsPath.Privacy(it), it.title)
        }
        SettingsArea.AiUsage -> {
            page(SettingsPath.Ai(AiPage.Memory), AiPage.Memory.title, SettingsMap.MEMORY_AI)
            page(SettingsPath.Ai(AiPage.Agents), AiPage.Agents.title, SettingsMap.AGENT_AI)
            page(SettingsPath.Ai(AiPage.SpendingLimit), AiPage.SpendingLimit.title, SettingsMap.SPENDING_LIMIT)
        }
    }
    SettingsRow(app, SettingsPath.More(area), "More")
}

@Composable
private fun MoreRows(app: App, view: SettingsView, area: SettingsArea) {
    SettingGroups(app, view, SettingsMap.groups(area, view))
    if (area == SettingsArea.AiUsage) SettingsRow(app, SettingsPath.Ai(AiPage.Limits), "Limits", "When Life slows down or stops")
    if (area == SettingsArea.Computer) {
        SettingsMap.newSections(view).forEach { SettingsRow(app, SettingsPath.Section(it.id), it.title) }
        if (app.store.settings.isDeveloperShown) SettingsRow(app, SettingsPath.Developer, "Developer", "For building and testing Life")
    }
    val changed = SettingsMap.changed(area, view).size
    SettingsRow(
        app, SettingsPath.Defaults(area), "Defaults",
        when (changed) {
            0 -> "Nothing changed"
            1 -> "1 setting changed"
            else -> "$changed settings changed"
        },
    )
    view.unreadLine?.let { Said(it, isProblem = true) }
}

@Composable
private fun AllRows(app: App, view: SettingsView) {
    val search = rememberTextFieldState()
    SettingField(search, "Search settings", isOneLine = true)
    val words = search.text.trim().toString()
    val withDeveloper = app.store.settings.isDeveloperShown
    val found = remember(view, words, withDeveloper) {
        if (words.isEmpty()) SettingsFind.all(view, withDeveloper).filter { it.isBuilt } else SettingsFind.matching(words, view)
    }
    view.unreadLine?.let { Said(it, isProblem = true) }
    Found(app, view, found)
}

@Composable
internal fun Found(app: App, view: SettingsView?, found: List<SettingsFind>) {
    if (found.isEmpty()) Said("No setting has that name.", isLarge = true)
    for (item in found) {
        if (item.isBuilt) SettingsRow(item.title, item.detail) { item.openingIn(view)?.let(app::openSettings) }
        else PlainRow(item.title, SettingNames.NOT_YET)
    }
}

@Composable
private fun DeveloperRows(app: App, view: SettingsView) {
    val store = app.store.settings
    var isShown by remember { mutableStateOf(store.isDeveloperShown) }
    SwitchRow("Show Developer", isOn = isShown) {
        isShown = it
        store.isDeveloperShown = it
    }
    SettingGroups(app, view, SettingsMap.groups(null, view))
}
